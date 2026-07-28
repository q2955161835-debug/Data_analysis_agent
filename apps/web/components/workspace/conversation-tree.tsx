"use client";

import { GitBranch } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import type { Conversation } from "@/lib/contracts";

import { ModeBadge } from "./mode-badge";

type TreeProps = {
  conversations: Conversation[];
  selectedId: number | null;
  onSelect: (id: number) => void;
};

export function ConversationTree({
  conversations,
  selectedId,
  onSelect,
}: TreeProps) {
  const { t } = useI18n();
  const knownIds = new Set(conversations.map((item) => item.id));
  const roots = conversations.filter(
    (item) =>
      item.parent_conversation_id === null ||
      !knownIds.has(item.parent_conversation_id),
  );

  return (
    <section className="conversation-rail">
      <div className="rail-heading">
        <GitBranch size={17} aria-hidden />
        <h2>{t("conversation.tree")}</h2>
      </div>
      {roots.length ? (
        <ul
          className="conversation-tree"
          role="tree"
          aria-label={t("conversation.tree")}
        >
          {roots.map((root) => (
            <ConversationNode
              key={root.id}
              node={root}
              conversations={conversations}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
        </ul>
      ) : (
        <p className="conversation-tree__empty">{t("conversation.empty")}</p>
      )}
    </section>
  );
}

function ConversationNode({
  node,
  conversations,
  selectedId,
  onSelect,
}: {
  node: Conversation;
  conversations: Conversation[];
  selectedId: number | null;
  onSelect: (id: number) => void;
}) {
  const children = conversations.filter(
    (item) => item.parent_conversation_id === node.id,
  );
  return (
    <li
      className="conversation-node"
      role="treeitem"
      aria-selected={selectedId === node.id}
      aria-current={selectedId === node.id ? "true" : undefined}
      aria-expanded={children.length ? true : undefined}
    >
      {node.parent_conversation_id !== null ? (
        <svg
          className="conversation-connector"
          data-testid={`conversation-connector-${node.id}`}
          data-parent-id={node.parent_conversation_id}
          viewBox="0 0 32 48"
          preserveAspectRatio="none"
          aria-hidden
        >
          <path d="M8 0 V23 Q8 31 16 31 H32" />
        </svg>
      ) : null}
      <button
        type="button"
        className="conversation-node__button"
        data-selected={selectedId === node.id || undefined}
        onClick={() => onSelect(node.id)}
      >
        <span className="conversation-node__dot" aria-hidden />
        <span className="conversation-node__copy">
          <strong>{node.title}</strong>
          <ModeBadge mode={node.mode} />
        </span>
      </button>
      {children.length ? (
        <ul role="group">
          {children.map((child) => (
            <ConversationNode
              key={child.id}
              node={child}
              conversations={conversations}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}
