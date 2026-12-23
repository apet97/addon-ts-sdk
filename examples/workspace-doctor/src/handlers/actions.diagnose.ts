import type { JsonValue } from "@apet97/clockify-addon-sdk/define";
import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { operations } from "../generated/operations.js";
import { diagnose } from "../lib/diagnose.js";
import { readOnlyProof } from "../lib/model.js";
import { parseQuestion } from "../lib/question.js";
import { QuestionError, readSnapshot } from "../lib/read.js";
import { DIAGNOSES } from "../lib/store.js";

/** Checked once at startup: every operation the action may call is a read in the behaviour model. */
const READ_ONLY = readOnlyProof(operations["actions.diagnose"]);

const handler: ActionHandler<"actions.diagnose"> = async (ctx) => {
  const question = parseQuestion(ctx.body);
  let snapshot;
  try {
    snapshot = await readSnapshot(
      ctx.clockify,
      ctx.userId,
      question,
      ctx.now(),
    );
  } catch (error) {
    if (error instanceof QuestionError)
      throw new FormError({ [error.field]: error.message });
    throw error;
  }
  const diagnosis = diagnose(snapshot, question.symptom, READ_ONLY);
  const stored = JSON.parse(JSON.stringify(diagnosis)) as JsonValue;
  await ctx.storage.put(DIAGNOSES, ctx.userId, stored);
  return { message: diagnosis.answer, diagnosis: stored };
};
export default handler;
