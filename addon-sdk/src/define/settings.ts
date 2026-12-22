import type {
  ClockifySetting,
  ClockifySettings,
  ClockifySettingsGroup,
  ClockifySettingsHeader,
  ClockifySettingsTab,
} from "../clockify/generated/v1_6";
import {
  createClockifyCheckboxSetting,
  createClockifyDropdownMultipleSetting,
  createClockifyDropdownSingleSetting,
  createClockifyLinkSetting,
  createClockifyNumberSetting,
  createClockifyTextSetting,
  createClockifyUserDropdownMultipleSetting,
  createClockifyUserDropdownSingleSetting,
  type ClockifyBaseSettingOptions,
} from "../clockify/clockify-settings";
import { AddonDefinitionError, entries, type Collection } from "./common";

export type ValueFor<T extends ClockifySetting["type"]> = T extends "CHECKBOX"
  ? boolean
  : T extends "NUMBER"
    ? number
    : T extends "DROPDOWN_MULTIPLE" | "USER_DROPDOWN_MULTIPLE"
      ? string[]
      : string;
type SettingValue = ValueFor<ClockifySetting["type"]>;
type Field = Omit<ClockifySetting, "id" | "value"> & {
  readonly id?: string;
  /** The default value. A TXT or LINK field may leave it out for an empty default. */
  readonly value?: SettingValue;
  /** A NUMBER setting takes fractions such as 7.5. Without it the add-on refuses every value that is not whole. */
  readonly fractions?: boolean;
};
type Banner = ClockifySettingsHeader | string;
type Group = Pick<ClockifySettingsGroup, "title" | "description"> & {
  readonly id?: string;
  readonly header?: Banner;
  readonly settings: Collection<Field>;
};
type Tab = Pick<ClockifySettingsTab, "name"> & {
  readonly id?: string;
  readonly header?: Banner;
  readonly settings?: Collection<Field>;
  readonly groups?: Collection<Group>;
};

export interface ManagedSettings<T extends Collection<Tab> = Collection<Tab>> {
  readonly kind: "managed";
  readonly tabs: T;
}

type Items<C> = C extends readonly (infer T)[] ? T : C extends object ? C[keyof C] : never;
type Fields<T> = T extends { readonly settings: infer C }
  ? C extends readonly (infer F)[]
    ? F
    : { [K in keyof C]: Omit<C[K], "id"> & { id: K } }[keyof C]
  : never;
type AllFields<T> = Fields<T> | (T extends { readonly groups: infer G } ? Fields<Items<G>> : never);
type SettingMap<F> = {
  [P in Extract<F, Field> as P["id"] & string]: ValueFor<P["type"]>;
};

/** The settings available to handlers, keyed by the declared field IDs. */
export type SettingsValues<S> =
  S extends ManagedSettings<infer T> ? SettingMap<AllFields<Items<T>>> : Record<never, never>;

function setting<I extends ClockifyBaseSettingOptions, O extends ClockifySetting>(
  create: (input: I) => O,
) {
  return <const Id extends string = string>(
    input: Omit<I, "accessLevel" | "id"> & {
      readonly id?: Id;
      readonly accessLevel?: I["accessLevel"];
    },
  ): O & { readonly id: Id } =>
    create({
      ...input,
      accessLevel: input.accessLevel ?? "ADMINS",
      id: input.id ?? "",
    } as I) as O & { readonly id: Id };
}

function emptyByDefault<O extends ClockifySetting>(
  create: (input: ClockifyBaseSettingOptions & { readonly value: string }) => O,
) {
  const make = setting(create);
  return <const Id extends string = string>(
    input: Omit<Parameters<typeof make<Id>>[0], "value"> & { readonly value?: string },
  ): O & { readonly id: Id } => make<Id>({ ...input, value: input.value ?? "" });
}

/** A text setting. Leave out `value`, or give "", for an empty default. */
export const text = emptyByDefault(createClockifyTextSetting);
const wholeNumber = setting(createClockifyNumberSetting);
/** A number setting. It takes whole numbers only, unless `fractions` is true. */
export const number = <const Id extends string = string>({
  fractions,
  ...input
}: Parameters<typeof wholeNumber<Id>>[0] & { readonly fractions?: boolean }) => ({
  ...wholeNumber<Id>(input as Parameters<typeof wholeNumber<Id>>[0]),
  ...(fractions !== undefined && { fractions }),
});
export const checkbox = setting(createClockifyCheckboxSetting);
/** A link setting. Leave out `value`, or give "", for an empty default. */
export const link = emptyByDefault(createClockifyLinkSetting);
export const dropdown = setting(createClockifyDropdownSingleSetting);
export const dropdownMultiple = setting(createClockifyDropdownMultipleSetting);
export const userDropdown = setting(createClockifyUserDropdownSingleSetting);
export const userDropdownMultiple = setting(createClockifyUserDropdownMultipleSetting);

export function header(value: Banner): ClockifySettingsHeader {
  return typeof value === "string" ? { title: value } : value;
}

export function group<const G extends Group>(options: G): G {
  return options;
}

export function tab<const T extends Tab>(options: T): T {
  return options;
}

/** Use a map to supply IDs, or pass arrays of descriptors with explicit IDs. */
export function managedSettings<const T extends Collection<Tab>>(input: {
  readonly tabs: T;
}): ManagedSettings<T> {
  return { kind: "managed", tabs: input.tabs };
}

/**
 * Clockify's manifest schema needs a setting value of at least one character, so a text or link setting
 * declared with the value "" goes into the manifest as this single space. Handlers never see it: a
 * saved or default value that is exactly this space reads as "".
 */
export const EMPTY_TEXT_SETTING_VALUE = " ";

const textual = (type: ClockifySetting["type"]) => type === "TXT" || type === "LINK";
const plain = <T>(value: T) => (value === EMPTY_TEXT_SETTING_VALUE ? "" : value);

function settings(items: Collection<Field>): ClockifySetting[] {
  return entries(items).map(([id, { fractions: _fractions, ...field }]) => ({
    ...field,
    id,
    // A missing value of another type fails the manifest check with its field path.
    value:
      textual(field.type) && (field.value ?? "") === ""
        ? EMPTY_TEXT_SETTING_VALUE
        : (field.value as SettingValue),
  }));
}

export function settingsManifest(spec: ManagedSettings): ClockifySettings {
  checkFractions(spec);
  return {
    tabs: entries(spec.tabs).map(([id, item]) => ({
      id,
      name: item.name,
      ...(item.header !== undefined && { header: header(item.header) }),
      ...(item.settings && { settings: settings(item.settings) }),
      ...(item.groups && {
        groups: entries(item.groups).map(([id, group]) => ({
          id,
          title: group.title,
          ...(group.description !== undefined && { description: group.description }),
          ...(group.header !== undefined && { header: header(group.header) }),
          settings: settings(group.settings),
        })),
      }),
    })),
  };
}

function fieldsOf(spec: ManagedSettings): (readonly [string, Field])[] {
  return entries(spec.tabs).flatMap(([, item]) => [
    ...(item.settings ? entries(item.settings) : []),
    ...(item.groups ? entries(item.groups).flatMap(([, group]) => entries(group.settings)) : []),
  ]);
}

/**
 * Why a number setting cannot hold one of `values`, for the person who saves the settings, or undefined. A NUMBER
 * setting without `fractions` takes whole numbers only, because Clockify's form accepts any number.
 */
export function fractionProblem(
  spec: ManagedSettings,
  values: Readonly<Record<string, unknown>>,
): string | undefined {
  const problems = fieldsOf(spec).flatMap(([id, { name, type, fractions }]) => {
    const value = Object.hasOwn(values, id) ? values[id] : undefined;
    return type === "NUMBER" &&
      !fractions &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      !Number.isInteger(value)
      ? [`Enter a whole number for "${name}". ${value} is not a whole number.`]
      : [];
  });
  return problems.length ? problems.join(" ") : undefined;
}

/** `fractions` belongs to NUMBER settings, and a default must be a value that the setting takes. */
function checkFractions(spec: ManagedSettings) {
  for (const [id, { type, fractions, value }] of fieldsOf(spec)) {
    if (fractions !== undefined && type !== "NUMBER")
      throw new AddonDefinitionError(`Setting ${id}: only a NUMBER setting can have fractions.`);
    if (fractionProblem(spec, { [id]: value }))
      throw new AddonDefinitionError(
        `Setting ${id} has the default ${String(value)} but takes whole numbers only. Set fractions to true if the code can store and use a fraction, or use a whole default.`,
      );
  }
}

export type Values = Readonly<Record<string, SettingValue>>;

/** The settings whose unfit saved value the owner of the add-on has heard of. */
export const UNFIT_SETTINGS_COLLECTION = "clockify:unfit-settings";

/** A setting that does not take a value, and why. It never holds the value, which can be a secret or an address. */
export interface UnfitSetting {
  readonly id: string;
  readonly reason: string;
}

export const unfitText = ({ id, reason }: UnfitSetting) =>
  `The value of setting "${id}" does not fit the manifest: ${reason}.`;

const LISTS: readonly ClockifySetting["type"][] = ["DROPDOWN_MULTIPLE", "USER_DROPDOWN_MULTIPLE"];

/** Why a setting does not take `value`, or undefined when it does. */
function unfitReason({ type, allowedValues, fractions }: Field, value: unknown) {
  if (type === "CHECKBOX")
    return typeof value === "boolean" ? undefined : "it is not true or false";
  if (type === "NUMBER") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "it is not a number";
    return fractions || Number.isInteger(value) ? undefined : "it is not a whole number";
  }
  const list = LISTS.includes(type);
  const texts: unknown = list ? value : [value];
  if (!Array.isArray(texts) || !texts.every((item) => typeof item === "string"))
    return list ? "it is not a list of texts" : "it is not a text";
  if (!allowedValues || texts.every((item) => allowedValues.includes(item))) return;
  return list ? "it holds an item that is not allowed" : "it is not one of the allowed values";
}

/**
 * The value of each declared setting: the one in `saved` when the setting takes it, else the default, which the
 * manifest check guarantees. `unfit` names the settings that do not take their saved value.
 */
export function settingValues(
  spec: ManagedSettings | undefined,
  saved: Readonly<Record<string, unknown>> = {},
): { readonly values: Values; readonly unfit: readonly UnfitSetting[] } {
  const values = new Map<string, SettingValue>();
  const unfit: UnfitSetting[] = [];
  for (const [id, field] of spec ? fieldsOf(spec) : []) {
    const reason = Object.hasOwn(saved, id) ? unfitReason(field, saved[id]) : undefined;
    if (reason) unfit.push({ id, reason });
    const kept = Object.hasOwn(saved, id) && !reason;
    const value = (kept ? saved[id] : (field.value ?? "")) as SettingValue;
    if (Array.isArray(value)) values.set(id, [...value]);
    else values.set(id, textual(field.type) ? plain(value) : value);
  }
  return { values: Object.fromEntries(values), unfit };
}

/**
 * What the settings are after an admin saved them. Clockify can send a setting that nobody changed, and the add-on may
 * not take its value since an update. So only a changed value is refused, and an unchanged one stays `stored` as it is,
 * for an update that takes it again.
 */
export function settingsChange(
  spec: ManagedSettings,
  saved: Readonly<Record<string, unknown>>,
  sent: readonly { readonly id: string; readonly value: unknown }[],
) {
  const text = (value: unknown) => JSON.stringify(plain(value));
  const changed = Object.fromEntries(
    sent
      .filter(({ id, value }) => text(value) !== text(saved[id]))
      .map((item) => [item.id, item.value]),
  );
  const { values, unfit } = settingValues(spec, { ...saved, ...changed });
  return {
    changed: Object.keys(changed),
    /** Why the add-on does not take what was sent, for its owner and without a value. Empty when it does. */
    refused: [
      ...unfit.filter(({ id }) => Object.hasOwn(changed, id)).map(unfitText),
      ...Object.keys(changed)
        .filter((id) => !Object.hasOwn(values, id))
        .map((id) => `The manifest has no setting "${id}".`),
      ...(new Set(sent.map(({ id }) => id)).size === sent.length
        ? []
        : ["One setting came twice."]),
    ],
    /** The part of it that the person who saved the settings can repair. */
    problem: fractionProblem(spec, changed),
    values,
    stored: {
      ...saved,
      ...values,
      ...Object.fromEntries(unfit.map(({ id }) => [id, saved[id]])),
    },
  };
}
