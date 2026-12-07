import { getDb } from "@/lib/db";
import { Card } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Textarea } from "@/components/ui/fields";
import { sendDocumentAction } from "@/modules/messages/actions";
import { composeDocumentEmail, describeMessage, documentLink, documentSummary, emailConfigured, messagesFor, senderFor, type DocKind } from "@/modules/messages/service";

/**
 * Email a document from its page: the address and subject are filled in,
 * the wording can be changed, and what went out before is listed with what
 * the provider reported (delivered, opened, bounced).
 */
export async function SendDocumentCard({ orgId, kind, id, returnTo, title }: { orgId: string; kind: DocKind; id: string; returnTo: string; title?: string }) {
  const db = await getDb();
  const doc = await documentSummary(db, orgId, kind, id);
  if (!doc) return null;
  const { company } = await senderFor(db, orgId);
  const link = documentLink(orgId, kind, id);
  const draft = composeDocumentEmail(doc, company, link);
  const entityType = kind === "statement" ? "customer" : kind;
  const history = await messagesFor(db, orgId, entityType, id);
  const configured = emailConfigured();
  return (
    <Card title={title ?? `Email ${doc.title.toLowerCase()}`}>
      {history.length ? (
        <ul className="mb-3 space-y-1 text-xs text-ink-2">
          {history.slice(0, 4).map((m) => (
            <li key={m.id} className={m.status === "bounced" || m.status === "failed" ? "text-bad" : m.status === "opened" || m.status === "delivered" ? "text-good" : ""}>
              {describeMessage(m)}
            </li>
          ))}
        </ul>
      ) : null}
      <details open={!history.length}>
        <summary className="cursor-pointer select-none text-sm text-ink-2 hover:text-ink">{history.length ? "Send again…" : "Send it"}</summary>
        <ActionForm action={sendDocumentAction} className="mt-3 space-y-2">
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="returnTo" value={returnTo} />
          <Field label="To">
            <Input name="to" type="text" defaultValue={draft.to} placeholder={doc.partyEmail ? undefined : `${doc.partyName} has no email on file`} required />
          </Field>
          <Field label="Cc">
            <Input name="cc" type="text" placeholder="optional" />
          </Field>
          <Field label="Subject">
            <Input name="subject" defaultValue={draft.subject} required />
          </Field>
          <Field label="Message" hint="The lines, total and a link to view or print follow it.">
            <Textarea name="intro" defaultValue={draft.intro} rows={3} />
          </Field>
          <SubmitButton variant="secondary" className="w-full">
            Send
          </SubmitButton>
          {!configured ? <p className="text-xs text-ink-3">Email is not set up yet: the message is kept here until RESEND_API_KEY is added. The link works either way.</p> : null}
        </ActionForm>
      </details>
      <p className="mt-3 text-xs text-ink-3">
        <a href={link} target="_blank" rel="noreferrer" className="text-brand hover:underline">
          What they will see
        </a>{" "}
        · the link in the email opens the document without signing in.
      </p>
    </Card>
  );
}
