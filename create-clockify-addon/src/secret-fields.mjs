/** A host that never resolves, so a form that wants an address gets one and nothing can be sent to it. */
const nowhere = "https://receiver.invalid/";
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
const unescape = (text) =>
  text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => entities[name]);

function attributesOf(tag) {
  return Object.fromEntries(
    [...tag.matchAll(/\s([\w:-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [
      name,
      value === undefined ? true : unescape(value),
    ]),
  );
}

/** Each form of a page that `form()` drew with a field for a secret or an address: its action and its fields as the page shows them. */
export function secretForms(html) {
  const forms = [];
  for (const [, head, body] of html.matchAll(
    /<form(\s[^>]*)>([\s\S]*?)<\/form>/g,
  )) {
    const fields = [];
    for (const [, tag, input, area, text] of body.matchAll(
      /<(?:(input)(\s[^>]*)|textarea(\s[^>]*)>([\s\S]*?)<\/textarea)>/g,
    )) {
      const at = attributesOf(tag ? input : area);
      if (!at.name || at.disabled || at.name.endsWith(":clear")) continue;
      if ((at.type === "checkbox" || at.type === "radio") && !at.checked)
        continue;
      fields.push({
        name: at.name,
        type: at.type,
        value: tag ? (at.value ?? "") : unescape(text.replace(/^\n/, "")),
      });
    }
    const secrets = fields
      .filter(({ type }) => type === "password")
      .map(({ name }) => name);
    if (secrets.length || fields.some(({ type }) => type === "url"))
      forms.push({ action: attributesOf(head).action, fields, secrets });
  }
  return forms;
}

/**
 * The bodies to try for a form, with `value` in each secret field: with an address in each empty field for one, so that
 * the add-on has a receiver, then as the page shows it, then with every empty field filled.
 */
export function submissions({ fields }, value) {
  const body = (secret, fills) => {
    const sent = {};
    for (const { name, type, value: shown } of fields) {
      const next =
        type === "password"
          ? secret
          : shown || !fills(type)
            ? shown
            : type === "url"
              ? nowhere
              : type === "number"
                ? "1"
                : "Example";
      sent[name] = Object.hasOwn(sent, name) ? [sent[name], next].flat() : next;
    }
    return sent;
  };
  const every = () => true;
  return [
    body(value, (type) => type === "url"),
    body(value, () => false),
    body(value, every),
    body(nowhere + value, every),
  ];
}

/**
 * Save each form with a field for a secret or an address, with `value` as the secret. Returns the secret fields that
 * took it and those that did not.
 */
export async function saveSecrets(pages, post, value) {
  const saved = new Set();
  const refused = new Set();
  for (const html of pages)
    for (const form of secretForms(html)) {
      const names = form.secrets.map((name) => `${name} of ${form.action}`);
      let ok = false;
      for (const body of submissions(form, value))
        if ((ok = await post(form.action, body))) break;
      for (const name of names) (ok ? saved : refused).add(name);
    }
  return { saved: [...saved], refused: [...refused] };
}
