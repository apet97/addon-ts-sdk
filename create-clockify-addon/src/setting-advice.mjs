/** What to do when a dropdown of people has no valid start value: Clockify has no empty one. */
const advice =
  'A dropdown of people cannot start empty: Clockify\'s manifest needs a value, and at installation Clockify sets it to the person who installs the add-on. To start with nobody, leave this setting out and let the add-on serve its own page with "settings": { "kind": "hosted" }, where a form can offer "nobody". To start with the installer, give any text, such as "installer".';

/** The advice for an error at the `value` of a user dropdown, or undefined for another error. */
export function peopleDropdownAdvice(spec, item) {
  const [, path] = /^\$\.(.+)\.value(?:\[\d+\])?$/.exec(item) ?? [];
  const setting = path
    ?.split(/[.[\]]+/)
    .filter(Boolean)
    .reduce((value, key) => value?.[key], spec);
  return typeof setting?.type === "string" &&
    setting.type.startsWith("USER_DROPDOWN_")
    ? advice
    : undefined;
}
