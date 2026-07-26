def test_chat_tables_exist(client):
    from app.core.db import SessionLocal
    from app.models.chat import CONVERSATION_MODES, CONVERSATION_STATES, Conversation, Message
    from app.models.modelconf import MODEL_ROLES, ModelConfig

    assert "service" in CONVERSATION_MODES and "pro" in CONVERSATION_MODES
    assert "greeting" in CONVERSATION_STATES and "archived" in CONVERSATION_STATES
    assert MODEL_ROLES == ("chat", "clarify", "codegen", "report")
    with SessionLocal() as db:
        assert db.query(Conversation).count() == 0
        assert db.query(Message).count() == 0
        assert db.query(ModelConfig).count() == 0
