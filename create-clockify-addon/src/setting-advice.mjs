/** Each field of a managed settings form, with the tab and the group that hold it. */
export function settingFields(settings) {
  return settings.tabs.flatMap((tab) => [
    ...(tab.settings ?? []).map((field) => ({ field, tab })),
    ...(tab.groups ?? []).flatMap((group) =>
      (group.settings ?? []).map((field) => ({ field, tab, group })),
    ),
  ]);
}

/** What to do when a dropdown of people has no start value: Clockify has no empty one. */
const advice = (example) =>
  `A dropdown of people cannot start empty: Clockify's manifest needs a value, and at installation Clockify sets it to the person who installs the add-on. To start with nobody, leave this setting out and let the add-on serve its own page with "settings": { "kind": "hosted" }, where a form can offer "nobody". To start with the installer, give any text: "value": ${example}.`;

const examples = {
  USER_DROPDOWN_SINGLE: '"installer"',
  USER_DROPDOWN_MULTIPLE: '["installer"]',
};

/** The advice for a missing or empty `value` of a user dropdown, or undefined for another error. */
export function peopleDropdownAdvice(spec, item) {
  const [, path] = /^\$\.(.+)\.value(?:\[\d+\])?$/.exec(item) ?? [];
  const setting = path
    ?.split(/[.[\]]+/)
    .filter(Boolean)
    .reduce((value, key) => value?.[key], spec);
  const example = examples[setting?.type];
  const empty = [setting?.value ?? ""].flat().every((value) => value === "");
  return example && empty ? advice(example) : undefined;
}
