import { form, html, list, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import type { Diagnosis, Evidence } from "../lib/model.js";
import { questionFields } from "../lib/question.js";
import { DIAGNOSES } from "../lib/store.js";

const handler: ComponentHandler<"components.doctor"> = async (ctx) => {
  const latest = (await ctx.storage.get<Diagnosis>(DIAGNOSES, ctx.userId))
    ?.value;
  return defineComponent({
    ...page("components.doctor"),
    body: [
      "Describe what looks wrong. The doctor reads the member's entries, rates and the workspace settings, changes nothing, and explains the cause with the records it read.",
      form({
        id: "question",
        action: "/actions/diagnose",
        fields: questionFields,
        submit: "Explain",
        values: {},
      }),
      latest ? report(latest) : "No diagnosis yet.",
    ],
  })(ctx);
};

function report(diagnosis: Diagnosis) {
  const cited = new Map(diagnosis.evidence.map((item) => [item.id, item]));
  return html`<section aria-label="Latest diagnosis">
    <h2>
      Latest diagnosis: ${diagnosis.subject.name}, ${diagnosis.window.from} to
      ${diagnosis.window.to}
    </h2>
    ${list({
      label: "Causes",
      items: diagnosis.findings,
      key: (finding) => finding.cause,
      order: () => 0,
      empty: "The records show none of the causes the doctor checks.",
      value: (finding) =>
        html`<strong>${finding.title}.</strong> ${finding.explanation}
          ${finding.next} Evidence:
          ${finding.evidence
            .map((id) => cited.get(id))
            .filter((item): item is Evidence => item !== undefined)
            .map((item) => item.text)
            .join(" ")}`,
    })}
    ${diagnosis.gaps.map((gap) => html`<p>Not checked: ${gap}</p>`)}
    ${table({
      caption: "What the doctor read",
      rows: diagnosis.reads,
      key: (read) => read.id.padStart(4, "0"),
      empty: "Nothing was read.",
      columns: [
        { label: "Read", value: (read) => read.id, rowHeader: true },
        { label: "Operation", value: (read) => read.operation },
        { label: "What", value: (read) => read.about },
        { label: "Records", value: (read) => read.records },
      ],
    })}
  </section>`;
}
export default handler;
