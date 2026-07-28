from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.models.user import utcnow


class DeliverableVersion(Base):
    __tablename__ = "deliverable_versions"
    __table_args__ = (
        UniqueConstraint(
            "project_id",
            "kind",
            "version",
            name="uq_deliverable_project_kind_version",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"), index=True)
    kind: Mapped[str] = mapped_column(String(30))  # report_docx | data_xlsx
    filename: Mapped[str] = mapped_column(String(300))
    version: Mapped[int] = mapped_column(Integer)
    note: Mapped[str] = mapped_column(String(300), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
