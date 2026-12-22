import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"actions.clear"> = () => ({ ok: true });
export default handler;
