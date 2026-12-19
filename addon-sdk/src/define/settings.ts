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
import { entries, type Collection } from "./common";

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
export const number = setting(createClockifyNumberSetting);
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

function settings(items: Collection<Field>): ClockifySetting[] {
  return entries(items).map(([id, field]) => ({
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

export type Values = Readonly<Record<string, SettingValue>>;

export function settingValues(
  spec: ClockifySettings | undefined,
  ...sources: readonly Readonly<Record<string, unknown>>[]
): Values | undefined {
  const fields =
    spec?.tabs.flatMap((tab) => [
      ...(tab.settings ?? []),
      ...(tab.groups ?? []).flatMap((group) => group.settings),
    ]) ?? [];
  const values = new Map<string, SettingValue>();
  for (const field of fields) {
    let value: unknown = field.value;
    for (const source of sources) if (Object.hasOwn(source, field.id)) value = source[field.id];
    if (Array.isArray(field.value)) {
      if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return;
      if (field.allowedValues && !value.every((item) => field.allowedValues!.includes(item)))
        return;
      values.set(field.id, [...value]);
    } else {
      if (
        typeof value !== typeof field.value ||
        (typeof value === "number" && !Number.isFinite(value))
      )
        return;
      if (field.allowedValues && typeof value === "string" && !field.allowedValues.includes(value))
        return;
      values.set(
        field.id,
        textual(field.type) && value === EMPTY_TEXT_SETTING_VALUE ? "" : (value as SettingValue),
      );
    }
  }
  return Object.fromEntries(values);
}
