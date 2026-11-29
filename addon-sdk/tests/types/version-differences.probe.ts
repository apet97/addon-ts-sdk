import {
  generated,
  type ClockifyComponent,
  type ClockifyManifest,
  type ClockifyWebhook,
} from "../../src";

type IsTrue<T extends true> = T;
type IsFalse<T extends false> = T;
type Includes<Union, Member> = Member extends Union ? true : false;
type Optional<T> = undefined extends T ? true : false;

type _v12NoInvoices = IsFalse<
  Includes<generated.v1_2.ClockifyComponent["type"], "invoices.action">
>;
type _v13NoInvoices = IsFalse<
  Includes<generated.v1_3.ClockifyComponent["type"], "invoices.action">
>;
type _v14HasInvoices = IsTrue<
  Includes<generated.v1_4.ClockifyComponent["type"], "invoices.action">
>;
type _v15HasInvoices = IsTrue<
  Includes<generated.v1_5.ClockifyComponent["type"], "invoices.action">
>;

type _v14NoTimeEntrySplit = IsFalse<
  Includes<generated.v1_4.ClockifyWebhook["event"], "TIME_ENTRY_SPLIT">
>;
type _v15HasTimeEntrySplit = IsTrue<
  Includes<generated.v1_5.ClockifyWebhook["event"], "TIME_ENTRY_SPLIT">
>;

type _v12LabelOptional = IsTrue<Optional<generated.v1_2.ClockifyComponent["label"]>>;
type _v13LabelRequired = IsFalse<Optional<generated.v1_3.ClockifyComponent["label"]>>;
type _v14LabelRequired = IsFalse<Optional<generated.v1_4.ClockifyComponent["label"]>>;
type _v15LabelRequired = IsFalse<Optional<generated.v1_5.ClockifyComponent["label"]>>;

type _v12ScopesRequired = IsFalse<Optional<generated.v1_2.ClockifyManifest["scopes"]>>;
type _v13ScopesOptional = IsTrue<Optional<generated.v1_3.ClockifyManifest["scopes"]>>;
type _v14ScopesOptional = IsTrue<Optional<generated.v1_4.ClockifyManifest["scopes"]>>;
type _v15ScopesOptional = IsTrue<Optional<generated.v1_5.ClockifyManifest["scopes"]>>;

type _v15SettingsAllowsSelfHostedPath = IsTrue<
  Includes<NonNullable<generated.v1_5.ClockifyManifest["settings"]>, string>
>;
type _v15SettingsAllowsStructuredSettings = IsTrue<
  Includes<
    NonNullable<generated.v1_5.ClockifyManifest["settings"]>,
    generated.v1_5.ClockifySettings
  >
>;

export type _VersionDifferenceProbes = [
  IsTrue<Includes<ClockifyManifest<"1.5.1">["schemaVersion"], "1.5.1">>,
  IsFalse<Includes<ClockifyWebhook<"1.5">["event"], "TIME_OFF_REQUEST_STARTED">>,
  IsTrue<Includes<ClockifyWebhook<"1.5.1">["event"], "TIME_OFF_REQUEST_STARTED">>,
  IsTrue<Includes<ClockifyWebhook<"1.6">["event"], "TIME_OFF_REQUEST_STARTED">>,
  IsFalse<Includes<ClockifyComponent<"1.5">["type"], "timeentries.action.uiblocks">>,
  IsFalse<Includes<ClockifyComponent<"1.5.1">["type"], "timeentries.action.uiblocks">>,
  IsTrue<Includes<ClockifyComponent<"1.6">["type"], "timeentries.action.uiblocks">>,
  _v12NoInvoices,
  _v13NoInvoices,
  _v14HasInvoices,
  _v15HasInvoices,
  _v14NoTimeEntrySplit,
  _v15HasTimeEntrySplit,
  _v12LabelOptional,
  _v13LabelRequired,
  _v14LabelRequired,
  _v15LabelRequired,
  _v12ScopesRequired,
  _v13ScopesOptional,
  _v14ScopesOptional,
  _v15ScopesOptional,
  _v15SettingsAllowsSelfHostedPath,
  _v15SettingsAllowsStructuredSettings,
];
