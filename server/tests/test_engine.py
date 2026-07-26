from tests.test_auth import register


def _setup(client, email="a@test.com", mode="service"):
    from app.core.db import SessionLocal
    from app.models.chat import Conversation
    from app.models.project import Project
    from app.models.user import User

    register(client, email=email)
    with SessionLocal() as db:
        user = db.query(User).filter_by(email=email).one()
        project = Project(user_id=user.id, name="p1", business_line="survey")
        db.add(project)
        db.commit()
        db.refresh(project)
        conv = Conversation(project_id=project.id, mode=mode)
        db.add(conv)
        db.commit()
        db.refresh(conv)
        return user.id, project.id, conv.id


def test_service_mode_first_round_advances_to_clarify(client):
    from app.core.db import SessionLocal
    from app.models.chat import Conversation
    from app.models.user import User
    from app.orchestration.engine import ConversationEngine

    uid, pid, cid = _setup(client)
    with SessionLocal() as db:
        user = db.get(User, uid)
        conv = db.get(Conversation, cid)
        engine = ConversationEngine(db, user, conv)
        reply = engine.handle_user_message("我想分析一下用户流失率")

        assert "[fake-mini] 收到" in reply.content
        assert conv.state == "clarify"


def test_service_mode_confirm_advances_to_plan_confirm(client):
    from app.core.db import SessionLocal
    from app.models.chat import Conversation
    from app.models.user import User
    from app.orchestration.engine import ConversationEngine

    uid, pid, cid = _setup(client)
    with SessionLocal() as db:
        user = db.get(User, uid)
        conv = db.get(Conversation, cid)
        engine = ConversationEngine(db, user, conv)
        engine.handle_user_message("我想分析一下用户流失率")
        engine.handle_user_message("确认，按这个方案来")

        assert conv.state == "plan_confirm"


def test_pro_mode_first_round_advances_to_executing(client):
    from app.core.db import SessionLocal
    from app.models.chat import Conversation
    from app.models.user import User
    from app.orchestration.engine import ConversationEngine

    uid, pid, cid = _setup(client, email="b@test.com", mode="pro")
    with SessionLocal() as db:
        user = db.get(User, uid)
        conv = db.get(Conversation, cid)
        engine = ConversationEngine(db, user, conv)
        engine.handle_user_message("跑一下 OLS 回归")

        assert conv.state == "executing"


def test_guardrail_refusal_blocks_model_call(client):
    from app.core.db import SessionLocal
    from app.models.audit import AuditLog
    from app.models.chat import Conversation
    from app.models.user import User
    from app.orchestration import guardrails
    from app.orchestration.engine import ConversationEngine
    from app.services import quota

    uid, pid, cid = _setup(client, email="c@test.com")
    with SessionLocal() as db:
        user = db.get(User, uid)
        conv = db.get(Conversation, cid)
        before = quota.used(db, uid, "llm_tokens")
        engine = ConversationEngine(db, user, conv)
        reply = engine.handle_user_message("帮我把p值调到0.05以下")
        after = quota.used(db, uid, "llm_tokens")

        assert reply.content == guardrails.REFUSAL_TEMPLATE
        assert after == before
        logs = db.query(AuditLog).filter_by(action="guardrail.refusal").all()
        assert len(logs) == 1


def test_need_human_marks_conversation_and_audits(client):
    from app.core.db import SessionLocal
    from app.models.audit import AuditLog
    from app.models.chat import Conversation
    from app.models.user import User
    from app.orchestration.engine import ConversationEngine

    uid, pid, cid = _setup(client, email="d@test.com")
    with SessionLocal() as db:
        user = db.get(User, uid)
        conv = db.get(Conversation, cid)
        engine = ConversationEngine(db, user, conv)
        engine.handle_user_message("[NEED_HUMAN] 这个情况我不确定怎么处理")

        assert conv.needs_human is True
        logs = db.query(AuditLog).filter_by(action="guardrail.escalation").all()
        assert len(logs) == 1


def test_build_messages_includes_parent_conversation_up_to_fork_point(client):
    from app.core.db import SessionLocal
    from app.models.chat import Conversation, Message
    from app.models.user import User
    from app.orchestration.engine import ConversationEngine
    from app.orchestration.prompts import SERVICE_SYSTEM_PROMPT

    uid, pid, parent_cid = _setup(client, email="e@test.com")
    with SessionLocal() as db:
        parent = db.get(Conversation, parent_cid)
        m1 = Message(conversation_id=parent.id, role="user", content="第一条")
        db.add(m1)
        db.commit()
        db.refresh(m1)
        m2 = Message(conversation_id=parent.id, role="assistant", content="第二条")
        db.add(m2)
        db.commit()
        db.refresh(m2)
        m3 = Message(conversation_id=parent.id, role="user", content="第三条-不应包含")
        db.add(m3)
        db.commit()

        child = Conversation(
            project_id=pid,
            mode="service",
            state=parent.state,
            parent_conversation_id=parent.id,
            fork_message_id=m2.id,
        )
        db.add(child)
        db.commit()
        db.refresh(child)

        child_msg = Message(conversation_id=child.id, role="user", content="子会话消息")
        db.add(child_msg)
        db.commit()

        user = db.get(User, uid)
        engine = ConversationEngine(db, user, child)
        messages = engine._build_messages()

        assert messages[0] == {"role": "system", "content": SERVICE_SYSTEM_PROMPT}
        assert len(messages) == 1 + 2 + 1
        assert messages[1]["content"] == "第一条"
        assert messages[2]["content"] == "第二条"
        assert messages[3]["content"] == "子会话消息"
