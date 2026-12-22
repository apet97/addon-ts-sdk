import { listAll } from "@apet97/clockify-addon-sdk/define";
import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { wordsOf } from "../lib/events.js";
import { ownerOf, readRules, saveRule } from "../lib/store.js";

const MOST_RULES = 200;

const handler: ActionHandler<"components.calendar.actions.addRule"> = async (
  ctx,
) => {
  const { project, task, tags = [] } = ctx.body;
  const keyword = wordsOf(ctx.body.keyword);
  if (!keyword || keyword.length > 100)
    throw new FormError({
      keyword: "Enter one or more words, such as standup, up to 100 letters.",
    });
  const [projects, known] = await Promise.all([
    listAll(ctx.clockify.projects.list, { archived: false }),
    listAll(ctx.clockify.tags.list, { archived: false }),
  ]);
  if (!projects.some(({ id }) => id === project))
    throw new FormError({ project: "Select one of the listed projects." });
  if (tags.some((tag) => !known.some(({ id }) => id === tag)))
    throw new FormError({ tags: "Select only the listed tags." });
  let chosen;
  if (task) {
    const tasks = await listAll(ctx.clockify.tasks.list, {
      projectId: project,
      "is-active": true,
    });
    chosen = tasks.find(
      ({ name }) => name.toLowerCase() === task.trim().toLowerCase(),
    );
    if (!chosen)
      throw new FormError({
        task: tasks.length
          ? `Enter one of the open tasks of this project: ${tasks.map(({ name }) => name).join(", ")}.`
          : "This project has no open task. Leave the task empty.",
      });
  }
  const owner = ownerOf(ctx);
  const rules = await readRules(owner);
  if (
    rules.length >= MOST_RULES &&
    !rules.some((rule) => rule.keyword === keyword)
  )
    throw new FormError({
      keyword: `You have ${MOST_RULES} rules. Remove one first.`,
    });
  await saveRule(owner, {
    keyword,
    projectId: project,
    ...(chosen && { task: { id: chosen.id, name: chosen.name } }),
    tagIds: tags,
  });
  return { message: `Saved the rule ${keyword}.` };
};
export default handler;
