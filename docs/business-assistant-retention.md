# Business Assistant — data retention proposal

Status: **proposal only.** Nothing is deleted automatically, and no existing conversation or audit record has been removed.

## What is stored today

| Table | Contents | Personal / business data |
|---|---|---|
| `BiConversation` | owner (userId), company, title (taken from the first question), timestamps | the title can contain a customer name |
| `BiMessage` | question text, intent, resolved parameters, the full answer card (figures, calculation, sources), an evidence snapshot (SalesRecord ids or sheet rows), method (`RULE_BASED`), duration | customer names, sales figures, bill numbers |
| `AuditLog` (`action = BI_ASSISTANT_QUESTION`) | userId, message id, conversation id, intent, answered yes/no, method, IP address, time | IP address. **No question text, figures or customer names** |

The local database holds 1 conversation, 2 messages and 2 audit rows (counted read-only on 2026-12-18).

How the tables are linked:
- Deleting a `BiConversation` deletes its `BiMessage` rows (`onDelete: Cascade`).
- `AuditLog.entityId` stores the message id as plain text, with **no foreign key**. Deleting conversations or messages therefore **does not delete or change audit records**. The audit row stays, and its message id then points to a message that no longer exists.
- `BiConversation.userId` has no cascade. A user who owns conversations cannot be hard-deleted until those conversations are handled. Users are normally deactivated rather than deleted, so this is rarely a problem.

## Recommendation

| Data | Keep for | Then |
|---|---|---|
| Conversations and messages | **12 months** after the conversation's last activity (`updatedAt`) | archive (optional), then delete |
| `BI_ASSISTANT_QUESTION` audit rows | **24 months** (or your statutory requirement, if longer) | delete, or first remove the IP address |
| Deactivated users' conversations | same 12 months, counted from deactivation | as above |

Why these periods:
- Answers are snapshots. The figures can change later as FMS bills are corrected or cancelled, so an old answer card is of little business value after a year, while it keeps holding customer names and amounts.
- The source of truth (`SalesRecord` and the FMS sheet) is unaffected. Any figure can be recalculated.
- The audit trail outlives the content, so who asked what kind of question, when, and whether it was answered stays provable without keeping the content itself.

## Options for removal (each needs your approval before it runs)

1. **Archive, then delete (recommended).** Export the expiring conversations and messages to an encrypted JSON file kept outside the application (access limited to admins), then delete those conversations. The messages cascade with them. Audit rows are untouched.
2. **Redact in place.** Replace `question`, `answer`, `evidence` and `title` with a fixed "[removed after retention period]" marker, keeping the row, its intent and its timestamps. The UI history then shows that a question existed, without its content. This is more work than deletion and offers little extra.
3. **Delete without archive.** The simplest option, but the content cannot be recovered.

Whichever is chosen, it should be:
- an **admin-run script**, not a scheduled job, at first;
- run as a **dry run first**, reporting the number of conversations and messages that would be affected, before any change;
- preceded by a **database backup**;
- recorded as one `AuditLog` row (`action = BI_RETENTION_PURGE`) with the counts and cutoff date, and no content;
- scoped by `companyId`.

A scheduled job could follow later, once the script has run correctly a few times and you approve it.

## Does deletion affect audit records?

No. Deleting conversations or messages leaves every `AuditLog` row in place, because there is no foreign key between them. Audit rows are only affected if they are purged separately. They should be kept longer than the content, and their IP address could be removed at the 12-month mark if you want to minimise personal data.

## Decisions needed from you

- [ ] Retention period for conversations (recommended: 12 months)
- [ ] Retention period for audit rows (recommended: 24 months), and whether to remove IP addresses earlier
- [ ] Removal option: archive then delete / redact / delete
- [ ] Where archives are stored and who can access them
