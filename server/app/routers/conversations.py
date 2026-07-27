from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.deps import get_current_user
from app.models.chat import CONVERSATION_MODES, Conversation, Message
from app.models.project import Project
from app.models.user import User
from app.orchestration.engine import ConversationEngine
from app.schemas import (
    ChatIn,
    ChatOut,
    ConversationIn,
    ConversationOut,
    DbId,
    ForkIn,
    MessageOut,
)
from app.services import audit
from app.services.quota import QuotaExceeded

router = APIRouter(tags=["conversations"])


def _conv_out(c: Conversation) -> ConversationOut:
    return ConversationOut(
        id=c.id,
        project_id=c.project_id,
        mode=c.mode,
        state=c.state,
        title=c.title,
        needs_human=c.needs_human,
        parent_conversation_id=c.parent_conversation_id,
        fork_message_id=c.fork_message_id,
    )


def _msg_out(m: Message) -> MessageOut:
    return MessageOut(id=m.id, role=m.role, content=m.content, meta=m.meta, created_at=m.created_at)


def _owned_project(db: Session, user: User, project_id: int) -> Project:
    project = db.query(Project).filter_by(id=project_id, user_id=user.id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return project


def _owned_conversation(db: Session, user: User, cid: int) -> Conversation:
    conv = (
        db.query(Conversation)
        .join(Project, Project.id == Conversation.project_id)
        .filter(Conversation.id == cid, Project.user_id == user.id)
        .first()
    )
    if conv is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    return conv


@router.post("/projects/{project_id}/conversations", response_model=ConversationOut, status_code=201)
def create_conversation(
    project_id: DbId,
    payload: ConversationIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ConversationOut:
    if payload.mode not in CONVERSATION_MODES:
        raise HTTPException(status_code=422, detail=f"mode 须为 {CONVERSATION_MODES} 之一")
    _owned_project(db, user, project_id)
    conv = Conversation(project_id=project_id, mode=payload.mode, title="新对话")
    db.add(conv)
    db.commit()
    db.refresh(conv)
    return _conv_out(conv)


@router.get("/projects/{project_id}/conversations", response_model=list[ConversationOut])
def list_conversations(
    project_id: DbId, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> list[ConversationOut]:
    _owned_project(db, user, project_id)
    rows = db.query(Conversation).filter_by(project_id=project_id).order_by(Conversation.id).all()
    return [_conv_out(c) for c in rows]


@router.get("/conversations/{cid}", response_model=ConversationOut)
def get_conversation(
    cid: DbId, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> ConversationOut:
    conv = _owned_conversation(db, user, cid)
    return _conv_out(conv)


@router.get("/conversations/{cid}/messages", response_model=list[MessageOut])
def list_messages(
    cid: DbId, user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> list[MessageOut]:
    conv = _owned_conversation(db, user, cid)
    rows = db.query(Message).filter_by(conversation_id=conv.id).order_by(Message.id).all()
    return [_msg_out(m) for m in rows]


@router.post("/conversations/{cid}/messages", response_model=ChatOut)
def post_message(
    cid: DbId,
    payload: ChatIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ChatOut:
    conv = _owned_conversation(db, user, cid)
    engine = ConversationEngine(db, user, conv)
    try:
        engine.handle_user_message(payload.content)
    except QuotaExceeded:
        raise HTTPException(status_code=402, detail="本月配额不足")

    recent = (
        db.query(Message)
        .filter_by(conversation_id=conv.id)
        .order_by(Message.id.desc())
        .limit(2)
        .all()
    )
    recent.reverse()
    user_msg, assistant_msg = recent[0], recent[1]
    return ChatOut(
        user_message=_msg_out(user_msg),
        assistant_message=_msg_out(assistant_msg),
        conversation=_conv_out(conv),
    )


@router.post("/conversations/{cid}/fork", response_model=ConversationOut, status_code=201)
def fork_conversation(
    cid: DbId,
    payload: ForkIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ConversationOut:
    parent = _owned_conversation(db, user, cid)
    if payload.mode not in CONVERSATION_MODES:
        raise HTTPException(status_code=422, detail=f"mode 须为 {CONVERSATION_MODES} 之一")
    fork_msg = db.query(Message).filter_by(id=payload.message_id, conversation_id=parent.id).first()
    if fork_msg is None:
        raise HTTPException(status_code=422, detail="message_id 不属于该会话")

    child = Conversation(
        project_id=parent.project_id,
        mode=payload.mode,
        state=parent.state,
        title=f"分支·{parent.title}",
        parent_conversation_id=parent.id,
        fork_message_id=fork_msg.id,
    )
    db.add(child)
    db.commit()
    db.refresh(child)
    audit.record(
        db,
        "conversation.fork",
        user_id=user.id,
        detail={"parent_id": parent.id, "child_id": child.id},
    )
    return _conv_out(child)
