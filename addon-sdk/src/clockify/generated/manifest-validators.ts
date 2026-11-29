// @ts-nocheck
// Unicode-length logic is derived from AJV; deep equality is derived from fast-deep-equal.
// See THIRD_PARTY_NOTICES.md in the package root for copyright and MIT license notices.

function clockifyUnicodeLength(value) {
  const length = value.length;
  let codePointLength = 0;
  let position = 0;
  let codeUnit;
  while (position < length) {
    codePointLength += 1;
    codeUnit = value.charCodeAt(position++);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && position < length) {
      codeUnit = value.charCodeAt(position);
      if ((codeUnit & 0xfc00) === 0xdc00) position += 1;
    }
  }
  return codePointLength;
}

function clockifyJsonDeepEqual(left, right) {
  if (left === right) return true;
  if (left && right && typeof left === "object" && typeof right === "object") {
    if (Array.isArray(left) !== Array.isArray(right)) return false;

    let length;
    let index;
    let keys;
    if (Array.isArray(left)) {
      length = left.length;
      if (length !== right.length) return false;
      for (index = length; index-- !== 0; ) {
        if (!clockifyJsonDeepEqual(left[index], right[index])) return false;
      }
      return true;
    }

    keys = Object.keys(left);
    length = keys.length;
    if (length !== Object.keys(right).length) return false;
    for (index = length; index-- !== 0; ) {
      if (!Object.prototype.hasOwnProperty.call(right, keys[index])) return false;
    }
    for (index = length; index-- !== 0; ) {
      const key = keys[index];
      if (!clockifyJsonDeepEqual(left[key], right[key])) return false;
    }
    return true;
  }
  return left !== left && right !== right;
}

function clockifyUriFormat(value) {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

const clockifyStandaloneFormats = {
  uri: { type: "string", validate: clockifyUriFormat },
};

"use strict";
export const validateManifest1_2 = validate10;
const schema11 = {"$schema":"http://json-schema.org/draft-04/schema#","type":"object","version":"1.2","definitions":{"url":{"format":"uri","pattern":"^https?://"},"webhook":{"type":"object","properties":{"event":{"type":"string","enum":["NEW_PROJECT","PROJECT_UPDATED","PROJECT_DELETED","NEW_TASK","TASK_UPDATED","TASK_DELETED","NEW_CLIENT","CLIENT_UPDATED","CLIENT_DELETED","NEW_TAG","TAG_UPDATED","TAG_DELETED","NEW_TIMER_STARTED","TIMER_STOPPED","TIME_ENTRY_UPDATED","TIME_ENTRY_DELETED","NEW_TIME_ENTRY","NEW_INVOICE","INVOICE_UPDATED","USER_JOINED_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_ACTIVATED_ON_WORKSPACE","USER_EMAIL_CHANGED","USER_UPDATED","NEW_APPROVAL_REQUEST","APPROVAL_REQUEST_STATUS_UPDATED","TIME_OFF_REQUESTED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_WITHDRAWN","BALANCE_UPDATED","USER_GROUP_CREATED","USER_GROUP_UPDATED","USER_GROUP_DELETED","EXPENSE_CREATED","EXPENSE_UPDATED","EXPENSE_DELETED","ASSIGNMENT_CREATED","ASSIGNMENT_UPDATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]},"lifecycle":{"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]},"scope":{"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]},"component":{"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type.","maxLength":25},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path"]},"setting":{"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]},"settingsHeader":{"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]},"settingsGroup":{"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]},"settingsTab":{"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]},"settings":{"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]},"selfHostedSettings":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."},"minimalSubscriptionPlan":{"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]}},"properties":{"schemaVersion":{"description":"All JSON schemes will be versioned and this field specifies which version will be used to validate JSON manifest. If no 'schemaVersion' is defined, latest JSON schema version will be used.","type":["string","integer"],"minLength":1,"minimum":1},"key":{"type":"string","minLength":2,"maxLength":50,"description":"Serves as addon identifier. All addons must have unique key."},"name":{"type":"string","minLength":1,"maxLength":50,"description":"Addon name"},"baseUrl":{"$ref":"#/definitions/url","description":"Base url on which addon app is hosted. This url with 'path' from the following entities is used when constructing urls for webhooks, components, lifecycle hooks, etc.","example":["https://addon-address.example.com/"]},"minimalSubscriptionPlan":{"$ref":"#/definitions/minimalSubscriptionPlan","description":"Minimal Clockify's subscription plan that is required for addon. This plan is used when checking if user's current plan is at least equal to the plan required by addon.","example":["PRO"]},"scopes":{"type":"array","uniqueItems":true,"description":"API scopes that addon is using.","items":{"$ref":"#/definitions/scope","example":["PROJECT_READ"]}},"description":{"type":"string","description":"Brief description of given addon functionalities and purpose."},"iconPath":{"type":"string","description":"Path to addon icon. Path is part of the url where image icon is being hosted. Full url is constructed by concatenating addon 'baseUrl' and path."},"lifecycle":{"type":"array","uniqueItems":true,"description":"List of defined lifecycle hooks for given addon.","items":{"$ref":"#/definitions/lifecycle"}},"webhooks":{"type":"array","uniqueItems":true,"description":"List of defined webhooks for given addon.","items":{"$ref":"#/definitions/webhook"}},"components":{"type":"array","description":"List of defined components for given addon.","uniqueItems":true,"items":{"$ref":"#/definitions/component"}},"settings":{"anyOf":[{"$ref":"#/definitions/selfHostedSettings"},{"$ref":"#/definitions/settings"}]}},"required":["key","name","baseUrl","minimalSubscriptionPlan","scopes"]};
const schema12 = {"format":"uri","pattern":"^https?://"};
const schema13 = {"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]};
const schema14 = {"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]};
const schema15 = {"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]};
const schema16 = {"type":"object","properties":{"event":{"type":"string","enum":["NEW_PROJECT","PROJECT_UPDATED","PROJECT_DELETED","NEW_TASK","TASK_UPDATED","TASK_DELETED","NEW_CLIENT","CLIENT_UPDATED","CLIENT_DELETED","NEW_TAG","TAG_UPDATED","TAG_DELETED","NEW_TIMER_STARTED","TIMER_STOPPED","TIME_ENTRY_UPDATED","TIME_ENTRY_DELETED","NEW_TIME_ENTRY","NEW_INVOICE","INVOICE_UPDATED","USER_JOINED_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_ACTIVATED_ON_WORKSPACE","USER_EMAIL_CHANGED","USER_UPDATED","NEW_APPROVAL_REQUEST","APPROVAL_REQUEST_STATUS_UPDATED","TIME_OFF_REQUESTED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_WITHDRAWN","BALANCE_UPDATED","USER_GROUP_CREATED","USER_GROUP_UPDATED","USER_GROUP_DELETED","EXPENSE_CREATED","EXPENSE_UPDATED","EXPENSE_DELETED","ASSIGNMENT_CREATED","ASSIGNMENT_UPDATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]};
const schema17 = {"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type.","maxLength":25},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path"]};
const schema18 = {"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."};
const func2 = clockifyUnicodeLength;
const func0 = clockifyJsonDeepEqual;
const formats0 = clockifyStandaloneFormats.uri;
const pattern0 = new RegExp("^https?://", "u");
const schema19 = {"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]};
const schema20 = {"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]};
const schema21 = {"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]};
const schema24 = {"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]};
const schema22 = {"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]};

function validate13(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.title === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.settings === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "settings"},message:"must have required property '"+"settings"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
else {
const err4 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
if(data.title !== undefined){
let data1 = data.title;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err5 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
else {
const err6 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err7 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
if(data.header !== undefined){
let data3 = data.header;
if(data3 && typeof data3 == "object" && !Array.isArray(data3)){
if(data3.title === undefined){
const err8 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
if(data3.title !== undefined){
let data4 = data3.title;
if(typeof data4 === "string"){
if(func2(data4) < 1){
const err9 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
else {
const err10 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
}
else {
const err11 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
if(data.settings !== undefined){
let data5 = data.settings;
if(Array.isArray(data5)){
if(data5.length < 1){
const err12 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(data6 && typeof data6 == "object" && !Array.isArray(data6)){
if(data6.id === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data6.name === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data6.accessLevel === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data6.type === undefined){
const err16 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
if(data6.value === undefined){
const err17 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(data6.id !== undefined){
let data7 = data6.id;
if(typeof data7 === "string"){
if(func2(data7) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data6.name !== undefined){
let data8 = data6.name;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err20 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
else {
const err21 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data6.description !== undefined){
if(typeof data6.description !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i0+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data6.placeholder !== undefined){
if(typeof data6.placeholder !== "string"){
const err23 = {instancePath:instancePath+"/settings/" + i0+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data6.accessLevel !== undefined){
let data11 = data6.accessLevel;
if(typeof data11 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((data11 === "ADMINS") || (data11 === "EVERYONE"))){
const err25 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema24.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data6.type !== undefined){
let data12 = data6.type;
if(typeof data12 !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
if(!((((((((data12 === "TXT") || (data12 === "NUMBER")) || (data12 === "DROPDOWN_SINGLE")) || (data12 === "DROPDOWN_MULTIPLE")) || (data12 === "CHECKBOX")) || (data12 === "LINK")) || (data12 === "USER_DROPDOWN_SINGLE")) || (data12 === "USER_DROPDOWN_MULTIPLE"))){
const err27 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema24.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
}
if(data6.key !== undefined){
if(typeof data6.key !== "string"){
const err28 = {instancePath:instancePath+"/settings/" + i0+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(data6.value !== undefined){
let data14 = data6.value;
if((((typeof data14 !== "string") && (!(typeof data14 == "number"))) && (!(Array.isArray(data14)))) && (typeof data14 !== "boolean")){
const err29 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema24.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
if(typeof data14 === "string"){
if(func2(data14) < 1){
const err30 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(Array.isArray(data14)){
if(data14.length < 1){
const err31 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
}
if(data6.allowedValues !== undefined){
if(!(Array.isArray(data6.allowedValues))){
const err32 = {instancePath:instancePath+"/settings/" + i0+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data6.required !== undefined){
if(typeof data6.required !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i0+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
if(data6.copyable !== undefined){
if(typeof data6.copyable !== "boolean"){
const err34 = {instancePath:instancePath+"/settings/" + i0+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
if(data6.readOnly !== undefined){
if(typeof data6.readOnly !== "boolean"){
const err35 = {instancePath:instancePath+"/settings/" + i0+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
}
else {
const err37 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
validate13.errors = vErrors;
return errors === 0;
}


function validate12(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err2 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
else {
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
if(data.name !== undefined){
let data1 = data.name;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err4 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
else {
const err5 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(data.header !== undefined){
let data2 = data.header;
if(data2 && typeof data2 == "object" && !Array.isArray(data2)){
if(data2.title === undefined){
const err6 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
if(data2.title !== undefined){
let data3 = data2.title;
if(typeof data3 === "string"){
if(func2(data3) < 1){
const err7 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
else {
const err8 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
}
else {
const err9 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.groups !== undefined){
let data4 = data.groups;
if(Array.isArray(data4)){
const len0 = data4.length;
for(let i0=0; i0<len0; i0++){
if(!(validate13(data4[i0], {instancePath:instancePath+"/groups/" + i0,parentData:data4,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate13.errors : vErrors.concat(validate13.errors);
errors = vErrors.length;
}
}
}
else {
const err10 = {instancePath:instancePath+"/groups",schemaPath:"#/properties/groups/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
if(data.settings !== undefined){
let data6 = data.settings;
if(Array.isArray(data6)){
const len1 = data6.length;
for(let i1=0; i1<len1; i1++){
let data7 = data6[i1];
if(data7 && typeof data7 == "object" && !Array.isArray(data7)){
if(data7.id === undefined){
const err11 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
if(data7.name === undefined){
const err12 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
if(data7.accessLevel === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data7.type === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data7.value === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data7.id !== undefined){
let data8 = data7.id;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err16 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
else {
const err17 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
}
if(data7.name !== undefined){
let data9 = data7.name;
if(typeof data9 === "string"){
if(func2(data9) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data7.description !== undefined){
if(typeof data7.description !== "string"){
const err20 = {instancePath:instancePath+"/settings/" + i1+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data7.placeholder !== undefined){
if(typeof data7.placeholder !== "string"){
const err21 = {instancePath:instancePath+"/settings/" + i1+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data7.accessLevel !== undefined){
let data12 = data7.accessLevel;
if(typeof data12 !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
if(!((data12 === "ADMINS") || (data12 === "EVERYONE"))){
const err23 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema24.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data7.type !== undefined){
let data13 = data7.type;
if(typeof data13 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((((((((data13 === "TXT") || (data13 === "NUMBER")) || (data13 === "DROPDOWN_SINGLE")) || (data13 === "DROPDOWN_MULTIPLE")) || (data13 === "CHECKBOX")) || (data13 === "LINK")) || (data13 === "USER_DROPDOWN_SINGLE")) || (data13 === "USER_DROPDOWN_MULTIPLE"))){
const err25 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema24.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data7.key !== undefined){
if(typeof data7.key !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i1+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data7.value !== undefined){
let data15 = data7.value;
if((((typeof data15 !== "string") && (!(typeof data15 == "number"))) && (!(Array.isArray(data15)))) && (typeof data15 !== "boolean")){
const err27 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema24.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(typeof data15 === "string"){
if(func2(data15) < 1){
const err28 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(Array.isArray(data15)){
if(data15.length < 1){
const err29 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
}
if(data7.allowedValues !== undefined){
if(!(Array.isArray(data7.allowedValues))){
const err30 = {instancePath:instancePath+"/settings/" + i1+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(data7.required !== undefined){
if(typeof data7.required !== "boolean"){
const err31 = {instancePath:instancePath+"/settings/" + i1+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data7.copyable !== undefined){
if(typeof data7.copyable !== "boolean"){
const err32 = {instancePath:instancePath+"/settings/" + i1+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data7.readOnly !== undefined){
if(typeof data7.readOnly !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i1+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
}
else {
const err34 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
}
else {
const err35 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
validate12.errors = vErrors;
return errors === 0;
}


function validate11(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.tabs === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "tabs"},message:"must have required property '"+"tabs"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.tabs !== undefined){
let data0 = data.tabs;
if(Array.isArray(data0)){
if(data0.length < 1){
const err1 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
const len0 = data0.length;
for(let i0=0; i0<len0; i0++){
if(!(validate12(data0[i0], {instancePath:instancePath+"/tabs/" + i0,parentData:data0,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate12.errors : vErrors.concat(validate12.errors);
errors = vErrors.length;
}
}
}
else {
const err2 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
}
else {
const err3 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
validate11.errors = vErrors;
return errors === 0;
}


function validate10(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.key === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "key"},message:"must have required property '"+"key"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.baseUrl === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "baseUrl"},message:"must have required property '"+"baseUrl"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.minimalSubscriptionPlan === undefined){
const err3 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "minimalSubscriptionPlan"},message:"must have required property '"+"minimalSubscriptionPlan"+"'"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
if(data.scopes === undefined){
const err4 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "scopes"},message:"must have required property '"+"scopes"+"'"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
if(data.schemaVersion !== undefined){
let data0 = data.schemaVersion;
if((typeof data0 !== "string") && (!((typeof data0 == "number") && (!(data0 % 1) && !isNaN(data0))))){
const err5 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/type",keyword:"type",params:{type: schema11.properties.schemaVersion.type},message:"must be string,integer"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
if(typeof data0 == "number"){
if(data0 < 1 || isNaN(data0)){
const err6 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minimum",keyword:"minimum",params:{comparison: ">=", limit: 1},message:"must be >= 1"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err7 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
}
if(data.key !== undefined){
let data1 = data.key;
if(typeof data1 === "string"){
if(func2(data1) > 50){
const err8 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
if(func2(data1) < 2){
const err9 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/minLength",keyword:"minLength",params:{limit: 2},message:"must NOT have fewer than 2 characters"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
else {
const err10 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
if(data.name !== undefined){
let data2 = data.name;
if(typeof data2 === "string"){
if(func2(data2) > 50){
const err11 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
if(func2(data2) < 1){
const err12 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
}
else {
const err13 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
}
if(data.baseUrl !== undefined){
let data3 = data.baseUrl;
if(typeof data3 === "string"){
if(!pattern0.test(data3)){
const err14 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/pattern",keyword:"pattern",params:{pattern: "^https?://"},message:"must match pattern \""+"^https?://"+"\""};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(!(formats0.validate(data3))){
const err15 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/format",keyword:"format",params:{format: "uri"},message:"must match format \""+"uri"+"\""};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
}
}
if(data.minimalSubscriptionPlan !== undefined){
let data4 = data.minimalSubscriptionPlan;
if(typeof data4 !== "string"){
const err16 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
if(!(((((data4 === "FREE") || (data4 === "BASIC")) || (data4 === "STANDARD")) || (data4 === "PRO")) || (data4 === "ENTERPRISE"))){
const err17 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/enum",keyword:"enum",params:{allowedValues: schema13.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
}
if(data.scopes !== undefined){
let data5 = data.scopes;
if(Array.isArray(data5)){
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(typeof data6 !== "string"){
const err18 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
if(!((((((((((((((((((((((((((((((data6 === "CLIENT_READ") || (data6 === "CLIENT_WRITE")) || (data6 === "PROJECT_READ")) || (data6 === "PROJECT_WRITE")) || (data6 === "TAG_READ")) || (data6 === "TAG_WRITE")) || (data6 === "TASK_READ")) || (data6 === "TASK_WRITE")) || (data6 === "TIME_ENTRY_READ")) || (data6 === "TIME_ENTRY_WRITE")) || (data6 === "EXPENSE_READ")) || (data6 === "EXPENSE_WRITE")) || (data6 === "INVOICE_READ")) || (data6 === "INVOICE_WRITE")) || (data6 === "USER_READ")) || (data6 === "USER_WRITE")) || (data6 === "GROUP_READ")) || (data6 === "GROUP_WRITE")) || (data6 === "WORKSPACE_READ")) || (data6 === "WORKSPACE_WRITE")) || (data6 === "CUSTOM_FIELDS_READ")) || (data6 === "CUSTOM_FIELDS_WRITE")) || (data6 === "APPROVAL_READ")) || (data6 === "APPROVAL_WRITE")) || (data6 === "SCHEDULING_READ")) || (data6 === "SCHEDULING_WRITE")) || (data6 === "REPORTS_READ")) || (data6 === "REPORTS_WRITE")) || (data6 === "TIME_OFF_READ")) || (data6 === "TIME_OFF_WRITE"))){
const err19 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/enum",keyword:"enum",params:{allowedValues: schema14.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
let i1 = data5.length;
let j0;
if(i1 > 1){
outer0:
for(;i1--;){
for(j0 = i1; j0--;){
if(func0(data5[i1], data5[j0])){
const err20 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/uniqueItems",keyword:"uniqueItems",params:{i: i1, j: j0},message:"must NOT have duplicate items (items ## "+j0+" and "+i1+" are identical)"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
break outer0;
}
}
}
}
}
else {
const err21 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err22 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data.iconPath !== undefined){
if(typeof data.iconPath !== "string"){
const err23 = {instancePath:instancePath+"/iconPath",schemaPath:"#/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data.lifecycle !== undefined){
let data9 = data.lifecycle;
if(Array.isArray(data9)){
const len1 = data9.length;
for(let i2=0; i2<len1; i2++){
let data10 = data9[i2];
if(data10 && typeof data10 == "object" && !Array.isArray(data10)){
if(data10.path === undefined){
const err24 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(data10.type === undefined){
const err25 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
if(data10.path !== undefined){
let data11 = data10.path;
if(typeof data11 === "string"){
if(func2(data11) < 1){
const err26 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
else {
const err27 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
}
if(data10.type !== undefined){
let data12 = data10.type;
if(typeof data12 !== "string"){
const err28 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
if(!((((data12 === "INSTALLED") || (data12 === "DELETED")) || (data12 === "SETTINGS_UPDATED")) || (data12 === "STATUS_CHANGED"))){
const err29 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/enum",keyword:"enum",params:{allowedValues: schema15.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
}
else {
const err30 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
let i3 = data9.length;
let j1;
if(i3 > 1){
outer1:
for(;i3--;){
for(j1 = i3; j1--;){
if(func0(data9[i3], data9[j1])){
const err31 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/uniqueItems",keyword:"uniqueItems",params:{i: i3, j: j1},message:"must NOT have duplicate items (items ## "+j1+" and "+i3+" are identical)"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
break outer1;
}
}
}
}
}
else {
const err32 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data.webhooks !== undefined){
let data13 = data.webhooks;
if(Array.isArray(data13)){
const len2 = data13.length;
for(let i4=0; i4<len2; i4++){
let data14 = data13[i4];
if(data14 && typeof data14 == "object" && !Array.isArray(data14)){
if(data14.event === undefined){
const err33 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "event"},message:"must have required property '"+"event"+"'"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
if(data14.path === undefined){
const err34 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
if(data14.event !== undefined){
let data15 = data14.event;
if(typeof data15 !== "string"){
const err35 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
if(!((((((((((((((((((((((((((((((((((((((((((data15 === "NEW_PROJECT") || (data15 === "PROJECT_UPDATED")) || (data15 === "PROJECT_DELETED")) || (data15 === "NEW_TASK")) || (data15 === "TASK_UPDATED")) || (data15 === "TASK_DELETED")) || (data15 === "NEW_CLIENT")) || (data15 === "CLIENT_UPDATED")) || (data15 === "CLIENT_DELETED")) || (data15 === "NEW_TAG")) || (data15 === "TAG_UPDATED")) || (data15 === "TAG_DELETED")) || (data15 === "NEW_TIMER_STARTED")) || (data15 === "TIMER_STOPPED")) || (data15 === "TIME_ENTRY_UPDATED")) || (data15 === "TIME_ENTRY_DELETED")) || (data15 === "NEW_TIME_ENTRY")) || (data15 === "NEW_INVOICE")) || (data15 === "INVOICE_UPDATED")) || (data15 === "USER_JOINED_WORKSPACE")) || (data15 === "USER_DELETED_FROM_WORKSPACE")) || (data15 === "USER_DEACTIVATED_ON_WORKSPACE")) || (data15 === "USER_ACTIVATED_ON_WORKSPACE")) || (data15 === "USER_EMAIL_CHANGED")) || (data15 === "USER_UPDATED")) || (data15 === "NEW_APPROVAL_REQUEST")) || (data15 === "APPROVAL_REQUEST_STATUS_UPDATED")) || (data15 === "TIME_OFF_REQUESTED")) || (data15 === "TIME_OFF_REQUEST_APPROVED")) || (data15 === "TIME_OFF_REQUEST_REJECTED")) || (data15 === "TIME_OFF_REQUEST_WITHDRAWN")) || (data15 === "BALANCE_UPDATED")) || (data15 === "USER_GROUP_CREATED")) || (data15 === "USER_GROUP_UPDATED")) || (data15 === "USER_GROUP_DELETED")) || (data15 === "EXPENSE_CREATED")) || (data15 === "EXPENSE_UPDATED")) || (data15 === "EXPENSE_DELETED")) || (data15 === "ASSIGNMENT_CREATED")) || (data15 === "ASSIGNMENT_UPDATED")) || (data15 === "ASSIGNMENT_DELETED")) || (data15 === "ASSIGNMENT_PUBLISHED"))){
const err36 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/enum",keyword:"enum",params:{allowedValues: schema16.properties.event.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
if(data14.path !== undefined){
let data16 = data14.path;
if(typeof data16 === "string"){
if(func2(data16) < 1){
const err37 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
else {
const err38 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
}
}
else {
const err39 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err39];
}
else {
vErrors.push(err39);
}
errors++;
}
}
let i5 = data13.length;
let j2;
if(i5 > 1){
outer2:
for(;i5--;){
for(j2 = i5; j2--;){
if(func0(data13[i5], data13[j2])){
const err40 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/uniqueItems",keyword:"uniqueItems",params:{i: i5, j: j2},message:"must NOT have duplicate items (items ## "+j2+" and "+i5+" are identical)"};
if(vErrors === null){
vErrors = [err40];
}
else {
vErrors.push(err40);
}
errors++;
break outer2;
}
}
}
}
}
else {
const err41 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err41];
}
else {
vErrors.push(err41);
}
errors++;
}
}
if(data.components !== undefined){
let data17 = data.components;
if(Array.isArray(data17)){
const len3 = data17.length;
for(let i6=0; i6<len3; i6++){
let data18 = data17[i6];
if(data18 && typeof data18 == "object" && !Array.isArray(data18)){
if(data18.type === undefined){
const err42 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err42];
}
else {
vErrors.push(err42);
}
errors++;
}
if(data18.accessLevel === undefined){
const err43 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err43];
}
else {
vErrors.push(err43);
}
errors++;
}
if(data18.path === undefined){
const err44 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err44];
}
else {
vErrors.push(err44);
}
errors++;
}
if(data18.type !== undefined){
let data19 = data18.type;
if(typeof data19 !== "string"){
const err45 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err45];
}
else {
vErrors.push(err45);
}
errors++;
}
if(!(((((((((data19 === "sidebar") || (data19 === "widget")) || (data19 === "timeoff.tab")) || (data19 === "schedule.tab")) || (data19 === "approvals.tab")) || (data19 === "reports.tab")) || (data19 === "activity.tab")) || (data19 === "team.tab")) || (data19 === "projects.tab"))){
const err46 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/enum",keyword:"enum",params:{allowedValues: schema17.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err46];
}
else {
vErrors.push(err46);
}
errors++;
}
}
if(data18.options !== undefined){
let data20 = data18.options;
if(!(data20 && typeof data20 == "object" && !Array.isArray(data20))){
const err47 = {instancePath:instancePath+"/components/" + i6+"/options",schemaPath:"#/definitions/component/properties/options/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err47];
}
else {
vErrors.push(err47);
}
errors++;
}
}
if(data18.label !== undefined){
let data21 = data18.label;
if(typeof data21 === "string"){
if(func2(data21) > 25){
const err48 = {instancePath:instancePath+"/components/" + i6+"/label",schemaPath:"#/definitions/component/properties/label/maxLength",keyword:"maxLength",params:{limit: 25},message:"must NOT have more than 25 characters"};
if(vErrors === null){
vErrors = [err48];
}
else {
vErrors.push(err48);
}
errors++;
}
}
else {
const err49 = {instancePath:instancePath+"/components/" + i6+"/label",schemaPath:"#/definitions/component/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err49];
}
else {
vErrors.push(err49);
}
errors++;
}
}
if(data18.accessLevel !== undefined){
let data22 = data18.accessLevel;
if(typeof data22 !== "string"){
const err50 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err50];
}
else {
vErrors.push(err50);
}
errors++;
}
if(!((data22 === "ADMINS") || (data22 === "EVERYONE"))){
const err51 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema17.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err51];
}
else {
vErrors.push(err51);
}
errors++;
}
}
if(data18.path !== undefined){
let data23 = data18.path;
if(typeof data23 === "string"){
if(func2(data23) < 1){
const err52 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err52];
}
else {
vErrors.push(err52);
}
errors++;
}
}
else {
const err53 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err53];
}
else {
vErrors.push(err53);
}
errors++;
}
}
if(data18.iconPath !== undefined){
if(typeof data18.iconPath !== "string"){
const err54 = {instancePath:instancePath+"/components/" + i6+"/iconPath",schemaPath:"#/definitions/component/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err54];
}
else {
vErrors.push(err54);
}
errors++;
}
}
if(data18.width !== undefined){
let data25 = data18.width;
if(!((typeof data25 == "number") && (!(data25 % 1) && !isNaN(data25)))){
const err55 = {instancePath:instancePath+"/components/" + i6+"/width",schemaPath:"#/definitions/component/properties/width/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err55];
}
else {
vErrors.push(err55);
}
errors++;
}
}
if(data18.height !== undefined){
let data26 = data18.height;
if(!((typeof data26 == "number") && (!(data26 % 1) && !isNaN(data26)))){
const err56 = {instancePath:instancePath+"/components/" + i6+"/height",schemaPath:"#/definitions/component/properties/height/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err56];
}
else {
vErrors.push(err56);
}
errors++;
}
}
}
else {
const err57 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err57];
}
else {
vErrors.push(err57);
}
errors++;
}
}
let i7 = data17.length;
let j3;
if(i7 > 1){
outer3:
for(;i7--;){
for(j3 = i7; j3--;){
if(func0(data17[i7], data17[j3])){
const err58 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/uniqueItems",keyword:"uniqueItems",params:{i: i7, j: j3},message:"must NOT have duplicate items (items ## "+j3+" and "+i7+" are identical)"};
if(vErrors === null){
vErrors = [err58];
}
else {
vErrors.push(err58);
}
errors++;
break outer3;
}
}
}
}
}
else {
const err59 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err59];
}
else {
vErrors.push(err59);
}
errors++;
}
}
if(data.settings !== undefined){
let data27 = data.settings;
const _errs61 = errors;
let valid22 = false;
const _errs62 = errors;
if(typeof data27 === "string"){
if(func2(data27) < 1){
const err60 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err60];
}
else {
vErrors.push(err60);
}
errors++;
}
}
else {
const err61 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err61];
}
else {
vErrors.push(err61);
}
errors++;
}
var _valid0 = _errs62 === errors;
valid22 = valid22 || _valid0;
if(!valid22){
const _errs65 = errors;
if(!(validate11(data27, {instancePath:instancePath+"/settings",parentData:data,parentDataProperty:"settings",rootData}))){
vErrors = vErrors === null ? validate11.errors : vErrors.concat(validate11.errors);
errors = vErrors.length;
}
var _valid0 = _errs65 === errors;
valid22 = valid22 || _valid0;
}
if(!valid22){
const err62 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/anyOf",keyword:"anyOf",params:{},message:"must match a schema in anyOf"};
if(vErrors === null){
vErrors = [err62];
}
else {
vErrors.push(err62);
}
errors++;
}
else {
errors = _errs61;
if(vErrors !== null){
if(_errs61){
vErrors.length = _errs61;
}
else {
vErrors = null;
}
}
}
}
}
else {
const err63 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err63];
}
else {
vErrors.push(err63);
}
errors++;
}
validate10.errors = vErrors;
return errors === 0;
}

export const validateManifest1_3 = validate17;
const schema26 = {"$schema":"http://json-schema.org/draft-04/schema#","type":"object","version":"1.3","definitions":{"url":{"format":"uri","pattern":"^https?://"},"webhook":{"type":"object","properties":{"event":{"type":"string","enum":["NEW_PROJECT","NEW_TASK","NEW_CLIENT","NEW_TAG","NEW_TIMER_STARTED","TIMER_STOPPED","TIME_ENTRY_UPDATED","TIME_ENTRY_DELETED","NEW_TIME_ENTRY","NEW_INVOICE","INVOICE_UPDATED","USER_JOINED_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_ACTIVATED_ON_WORKSPACE","NEW_APPROVAL_REQUEST","APPROVAL_REQUEST_STATUS_UPDATED","TIME_OFF_REQUESTED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_WITHDRAWN","BALANCE_UPDATED"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]},"lifecycle":{"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]},"scope":{"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]},"component":{"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]},"setting":{"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]},"settingsHeader":{"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]},"settingsGroup":{"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]},"settingsTab":{"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]},"settings":{"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]},"selfHostedSettings":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."},"minimalSubscriptionPlan":{"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]}},"properties":{"schemaVersion":{"description":"All JSON schemes will be versioned and this field specifies which version will be used to validate JSON manifest. If no 'schemaVersion' is defined, latest JSON schema version will be used.","type":["string","integer"],"minLength":1,"minimum":1},"key":{"type":"string","minLength":2,"maxLength":50,"description":"Serves as addon identifier. All addons must have unique key."},"name":{"type":"string","minLength":1,"maxLength":50,"description":"Addon name"},"baseUrl":{"$ref":"#/definitions/url","description":"Base url on which addon app is hosted. This url with 'path' from the following entities is used when constructing urls for webhooks, components, lifecycle hooks, etc.","example":["https://addon-address.example.com/"]},"minimalSubscriptionPlan":{"$ref":"#/definitions/minimalSubscriptionPlan","description":"Minimal Clockify's subscription plan that is required for addon. This plan is used when checking if user's current plan is at least equal to the plan required by addon.","example":["PRO"]},"scopes":{"type":"array","uniqueItems":true,"description":"API scopes that addon is using.","items":{"$ref":"#/definitions/scope","example":["PROJECT_READ"]}},"description":{"type":"string","description":"Brief description of given addon functionalities and purpose."},"iconPath":{"type":"string","description":"Path to addon icon. Path is part of the url where image icon is being hosted. Full url is constructed by concatenating addon 'baseUrl' and path."},"lifecycle":{"type":"array","uniqueItems":true,"description":"List of defined lifecycle hooks for given addon.","items":{"$ref":"#/definitions/lifecycle"}},"webhooks":{"type":"array","uniqueItems":true,"description":"List of defined webhooks for given addon.","items":{"$ref":"#/definitions/webhook"}},"components":{"type":"array","description":"List of defined components for given addon.","uniqueItems":true,"items":{"$ref":"#/definitions/component"}},"settings":{"anyOf":[{"$ref":"#/definitions/selfHostedSettings"},{"$ref":"#/definitions/settings"}]}},"required":["key","name","baseUrl","minimalSubscriptionPlan"]};
const schema27 = {"format":"uri","pattern":"^https?://"};
const schema28 = {"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]};
const schema29 = {"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]};
const schema30 = {"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]};
const schema31 = {"type":"object","properties":{"event":{"type":"string","enum":["NEW_PROJECT","NEW_TASK","NEW_CLIENT","NEW_TAG","NEW_TIMER_STARTED","TIMER_STOPPED","TIME_ENTRY_UPDATED","TIME_ENTRY_DELETED","NEW_TIME_ENTRY","NEW_INVOICE","INVOICE_UPDATED","USER_JOINED_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_ACTIVATED_ON_WORKSPACE","NEW_APPROVAL_REQUEST","APPROVAL_REQUEST_STATUS_UPDATED","TIME_OFF_REQUESTED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_WITHDRAWN","BALANCE_UPDATED"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]};
const schema32 = {"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]};
const schema33 = {"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."};
const schema34 = {"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]};
const schema35 = {"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]};
const schema36 = {"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]};
const schema39 = {"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]};
const schema37 = {"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]};

function validate20(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.title === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.settings === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "settings"},message:"must have required property '"+"settings"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
else {
const err4 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
if(data.title !== undefined){
let data1 = data.title;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err5 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
else {
const err6 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err7 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
if(data.header !== undefined){
let data3 = data.header;
if(data3 && typeof data3 == "object" && !Array.isArray(data3)){
if(data3.title === undefined){
const err8 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
if(data3.title !== undefined){
let data4 = data3.title;
if(typeof data4 === "string"){
if(func2(data4) < 1){
const err9 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
else {
const err10 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
}
else {
const err11 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
if(data.settings !== undefined){
let data5 = data.settings;
if(Array.isArray(data5)){
if(data5.length < 1){
const err12 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(data6 && typeof data6 == "object" && !Array.isArray(data6)){
if(data6.id === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data6.name === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data6.accessLevel === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data6.type === undefined){
const err16 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
if(data6.value === undefined){
const err17 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(data6.id !== undefined){
let data7 = data6.id;
if(typeof data7 === "string"){
if(func2(data7) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data6.name !== undefined){
let data8 = data6.name;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err20 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
else {
const err21 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data6.description !== undefined){
if(typeof data6.description !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i0+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data6.placeholder !== undefined){
if(typeof data6.placeholder !== "string"){
const err23 = {instancePath:instancePath+"/settings/" + i0+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data6.accessLevel !== undefined){
let data11 = data6.accessLevel;
if(typeof data11 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((data11 === "ADMINS") || (data11 === "EVERYONE"))){
const err25 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema39.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data6.type !== undefined){
let data12 = data6.type;
if(typeof data12 !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
if(!((((((((data12 === "TXT") || (data12 === "NUMBER")) || (data12 === "DROPDOWN_SINGLE")) || (data12 === "DROPDOWN_MULTIPLE")) || (data12 === "CHECKBOX")) || (data12 === "LINK")) || (data12 === "USER_DROPDOWN_SINGLE")) || (data12 === "USER_DROPDOWN_MULTIPLE"))){
const err27 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema39.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
}
if(data6.key !== undefined){
if(typeof data6.key !== "string"){
const err28 = {instancePath:instancePath+"/settings/" + i0+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(data6.value !== undefined){
let data14 = data6.value;
if((((typeof data14 !== "string") && (!(typeof data14 == "number"))) && (!(Array.isArray(data14)))) && (typeof data14 !== "boolean")){
const err29 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema39.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
if(typeof data14 === "string"){
if(func2(data14) < 1){
const err30 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(Array.isArray(data14)){
if(data14.length < 1){
const err31 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
}
if(data6.allowedValues !== undefined){
if(!(Array.isArray(data6.allowedValues))){
const err32 = {instancePath:instancePath+"/settings/" + i0+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data6.required !== undefined){
if(typeof data6.required !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i0+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
if(data6.copyable !== undefined){
if(typeof data6.copyable !== "boolean"){
const err34 = {instancePath:instancePath+"/settings/" + i0+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
if(data6.readOnly !== undefined){
if(typeof data6.readOnly !== "boolean"){
const err35 = {instancePath:instancePath+"/settings/" + i0+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
}
else {
const err37 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
validate20.errors = vErrors;
return errors === 0;
}


function validate19(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err2 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
else {
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
if(data.name !== undefined){
let data1 = data.name;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err4 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
else {
const err5 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(data.header !== undefined){
let data2 = data.header;
if(data2 && typeof data2 == "object" && !Array.isArray(data2)){
if(data2.title === undefined){
const err6 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
if(data2.title !== undefined){
let data3 = data2.title;
if(typeof data3 === "string"){
if(func2(data3) < 1){
const err7 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
else {
const err8 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
}
else {
const err9 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.groups !== undefined){
let data4 = data.groups;
if(Array.isArray(data4)){
const len0 = data4.length;
for(let i0=0; i0<len0; i0++){
if(!(validate20(data4[i0], {instancePath:instancePath+"/groups/" + i0,parentData:data4,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate20.errors : vErrors.concat(validate20.errors);
errors = vErrors.length;
}
}
}
else {
const err10 = {instancePath:instancePath+"/groups",schemaPath:"#/properties/groups/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
if(data.settings !== undefined){
let data6 = data.settings;
if(Array.isArray(data6)){
const len1 = data6.length;
for(let i1=0; i1<len1; i1++){
let data7 = data6[i1];
if(data7 && typeof data7 == "object" && !Array.isArray(data7)){
if(data7.id === undefined){
const err11 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
if(data7.name === undefined){
const err12 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
if(data7.accessLevel === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data7.type === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data7.value === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data7.id !== undefined){
let data8 = data7.id;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err16 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
else {
const err17 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
}
if(data7.name !== undefined){
let data9 = data7.name;
if(typeof data9 === "string"){
if(func2(data9) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data7.description !== undefined){
if(typeof data7.description !== "string"){
const err20 = {instancePath:instancePath+"/settings/" + i1+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data7.placeholder !== undefined){
if(typeof data7.placeholder !== "string"){
const err21 = {instancePath:instancePath+"/settings/" + i1+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data7.accessLevel !== undefined){
let data12 = data7.accessLevel;
if(typeof data12 !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
if(!((data12 === "ADMINS") || (data12 === "EVERYONE"))){
const err23 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema39.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data7.type !== undefined){
let data13 = data7.type;
if(typeof data13 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((((((((data13 === "TXT") || (data13 === "NUMBER")) || (data13 === "DROPDOWN_SINGLE")) || (data13 === "DROPDOWN_MULTIPLE")) || (data13 === "CHECKBOX")) || (data13 === "LINK")) || (data13 === "USER_DROPDOWN_SINGLE")) || (data13 === "USER_DROPDOWN_MULTIPLE"))){
const err25 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema39.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data7.key !== undefined){
if(typeof data7.key !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i1+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data7.value !== undefined){
let data15 = data7.value;
if((((typeof data15 !== "string") && (!(typeof data15 == "number"))) && (!(Array.isArray(data15)))) && (typeof data15 !== "boolean")){
const err27 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema39.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(typeof data15 === "string"){
if(func2(data15) < 1){
const err28 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(Array.isArray(data15)){
if(data15.length < 1){
const err29 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
}
if(data7.allowedValues !== undefined){
if(!(Array.isArray(data7.allowedValues))){
const err30 = {instancePath:instancePath+"/settings/" + i1+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(data7.required !== undefined){
if(typeof data7.required !== "boolean"){
const err31 = {instancePath:instancePath+"/settings/" + i1+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data7.copyable !== undefined){
if(typeof data7.copyable !== "boolean"){
const err32 = {instancePath:instancePath+"/settings/" + i1+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data7.readOnly !== undefined){
if(typeof data7.readOnly !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i1+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
}
else {
const err34 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
}
else {
const err35 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
validate19.errors = vErrors;
return errors === 0;
}


function validate18(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.tabs === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "tabs"},message:"must have required property '"+"tabs"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.tabs !== undefined){
let data0 = data.tabs;
if(Array.isArray(data0)){
if(data0.length < 1){
const err1 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
const len0 = data0.length;
for(let i0=0; i0<len0; i0++){
if(!(validate19(data0[i0], {instancePath:instancePath+"/tabs/" + i0,parentData:data0,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate19.errors : vErrors.concat(validate19.errors);
errors = vErrors.length;
}
}
}
else {
const err2 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
}
else {
const err3 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
validate18.errors = vErrors;
return errors === 0;
}


function validate17(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.key === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "key"},message:"must have required property '"+"key"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.baseUrl === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "baseUrl"},message:"must have required property '"+"baseUrl"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.minimalSubscriptionPlan === undefined){
const err3 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "minimalSubscriptionPlan"},message:"must have required property '"+"minimalSubscriptionPlan"+"'"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
if(data.schemaVersion !== undefined){
let data0 = data.schemaVersion;
if((typeof data0 !== "string") && (!((typeof data0 == "number") && (!(data0 % 1) && !isNaN(data0))))){
const err4 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/type",keyword:"type",params:{type: schema26.properties.schemaVersion.type},message:"must be string,integer"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
if(typeof data0 == "number"){
if(data0 < 1 || isNaN(data0)){
const err5 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minimum",keyword:"minimum",params:{comparison: ">=", limit: 1},message:"must be >= 1"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err6 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
}
if(data.key !== undefined){
let data1 = data.key;
if(typeof data1 === "string"){
if(func2(data1) > 50){
const err7 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
if(func2(data1) < 2){
const err8 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/minLength",keyword:"minLength",params:{limit: 2},message:"must NOT have fewer than 2 characters"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
else {
const err9 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.name !== undefined){
let data2 = data.name;
if(typeof data2 === "string"){
if(func2(data2) > 50){
const err10 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
if(func2(data2) < 1){
const err11 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
else {
const err12 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
}
if(data.baseUrl !== undefined){
let data3 = data.baseUrl;
if(typeof data3 === "string"){
if(!pattern0.test(data3)){
const err13 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/pattern",keyword:"pattern",params:{pattern: "^https?://"},message:"must match pattern \""+"^https?://"+"\""};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(!(formats0.validate(data3))){
const err14 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/format",keyword:"format",params:{format: "uri"},message:"must match format \""+"uri"+"\""};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
}
}
if(data.minimalSubscriptionPlan !== undefined){
let data4 = data.minimalSubscriptionPlan;
if(typeof data4 !== "string"){
const err15 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(!(((((data4 === "FREE") || (data4 === "BASIC")) || (data4 === "STANDARD")) || (data4 === "PRO")) || (data4 === "ENTERPRISE"))){
const err16 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/enum",keyword:"enum",params:{allowedValues: schema28.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
if(data.scopes !== undefined){
let data5 = data.scopes;
if(Array.isArray(data5)){
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(typeof data6 !== "string"){
const err17 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(!((((((((((((((((((((((((((((((data6 === "CLIENT_READ") || (data6 === "CLIENT_WRITE")) || (data6 === "PROJECT_READ")) || (data6 === "PROJECT_WRITE")) || (data6 === "TAG_READ")) || (data6 === "TAG_WRITE")) || (data6 === "TASK_READ")) || (data6 === "TASK_WRITE")) || (data6 === "TIME_ENTRY_READ")) || (data6 === "TIME_ENTRY_WRITE")) || (data6 === "EXPENSE_READ")) || (data6 === "EXPENSE_WRITE")) || (data6 === "INVOICE_READ")) || (data6 === "INVOICE_WRITE")) || (data6 === "USER_READ")) || (data6 === "USER_WRITE")) || (data6 === "GROUP_READ")) || (data6 === "GROUP_WRITE")) || (data6 === "WORKSPACE_READ")) || (data6 === "WORKSPACE_WRITE")) || (data6 === "CUSTOM_FIELDS_READ")) || (data6 === "CUSTOM_FIELDS_WRITE")) || (data6 === "APPROVAL_READ")) || (data6 === "APPROVAL_WRITE")) || (data6 === "SCHEDULING_READ")) || (data6 === "SCHEDULING_WRITE")) || (data6 === "REPORTS_READ")) || (data6 === "REPORTS_WRITE")) || (data6 === "TIME_OFF_READ")) || (data6 === "TIME_OFF_WRITE"))){
const err18 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/enum",keyword:"enum",params:{allowedValues: schema29.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
let i1 = data5.length;
let j0;
if(i1 > 1){
outer0:
for(;i1--;){
for(j0 = i1; j0--;){
if(func0(data5[i1], data5[j0])){
const err19 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/uniqueItems",keyword:"uniqueItems",params:{i: i1, j: j0},message:"must NOT have duplicate items (items ## "+j0+" and "+i1+" are identical)"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
break outer0;
}
}
}
}
}
else {
const err20 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err21 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data.iconPath !== undefined){
if(typeof data.iconPath !== "string"){
const err22 = {instancePath:instancePath+"/iconPath",schemaPath:"#/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data.lifecycle !== undefined){
let data9 = data.lifecycle;
if(Array.isArray(data9)){
const len1 = data9.length;
for(let i2=0; i2<len1; i2++){
let data10 = data9[i2];
if(data10 && typeof data10 == "object" && !Array.isArray(data10)){
if(data10.path === undefined){
const err23 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
if(data10.type === undefined){
const err24 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(data10.path !== undefined){
let data11 = data10.path;
if(typeof data11 === "string"){
if(func2(data11) < 1){
const err25 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
else {
const err26 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data10.type !== undefined){
let data12 = data10.type;
if(typeof data12 !== "string"){
const err27 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(!((((data12 === "INSTALLED") || (data12 === "DELETED")) || (data12 === "SETTINGS_UPDATED")) || (data12 === "STATUS_CHANGED"))){
const err28 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/enum",keyword:"enum",params:{allowedValues: schema30.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
}
else {
const err29 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
let i3 = data9.length;
let j1;
if(i3 > 1){
outer1:
for(;i3--;){
for(j1 = i3; j1--;){
if(func0(data9[i3], data9[j1])){
const err30 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/uniqueItems",keyword:"uniqueItems",params:{i: i3, j: j1},message:"must NOT have duplicate items (items ## "+j1+" and "+i3+" are identical)"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
break outer1;
}
}
}
}
}
else {
const err31 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data.webhooks !== undefined){
let data13 = data.webhooks;
if(Array.isArray(data13)){
const len2 = data13.length;
for(let i4=0; i4<len2; i4++){
let data14 = data13[i4];
if(data14 && typeof data14 == "object" && !Array.isArray(data14)){
if(data14.event === undefined){
const err32 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "event"},message:"must have required property '"+"event"+"'"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
if(data14.path === undefined){
const err33 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
if(data14.event !== undefined){
let data15 = data14.event;
if(typeof data15 !== "string"){
const err34 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
if(!((((((((((((((((((((((data15 === "NEW_PROJECT") || (data15 === "NEW_TASK")) || (data15 === "NEW_CLIENT")) || (data15 === "NEW_TAG")) || (data15 === "NEW_TIMER_STARTED")) || (data15 === "TIMER_STOPPED")) || (data15 === "TIME_ENTRY_UPDATED")) || (data15 === "TIME_ENTRY_DELETED")) || (data15 === "NEW_TIME_ENTRY")) || (data15 === "NEW_INVOICE")) || (data15 === "INVOICE_UPDATED")) || (data15 === "USER_JOINED_WORKSPACE")) || (data15 === "USER_DELETED_FROM_WORKSPACE")) || (data15 === "USER_DEACTIVATED_ON_WORKSPACE")) || (data15 === "USER_ACTIVATED_ON_WORKSPACE")) || (data15 === "NEW_APPROVAL_REQUEST")) || (data15 === "APPROVAL_REQUEST_STATUS_UPDATED")) || (data15 === "TIME_OFF_REQUESTED")) || (data15 === "TIME_OFF_REQUEST_APPROVED")) || (data15 === "TIME_OFF_REQUEST_REJECTED")) || (data15 === "TIME_OFF_REQUEST_WITHDRAWN")) || (data15 === "BALANCE_UPDATED"))){
const err35 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/enum",keyword:"enum",params:{allowedValues: schema31.properties.event.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
if(data14.path !== undefined){
let data16 = data14.path;
if(typeof data16 === "string"){
if(func2(data16) < 1){
const err36 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
else {
const err37 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
}
let i5 = data13.length;
let j2;
if(i5 > 1){
outer2:
for(;i5--;){
for(j2 = i5; j2--;){
if(func0(data13[i5], data13[j2])){
const err39 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/uniqueItems",keyword:"uniqueItems",params:{i: i5, j: j2},message:"must NOT have duplicate items (items ## "+j2+" and "+i5+" are identical)"};
if(vErrors === null){
vErrors = [err39];
}
else {
vErrors.push(err39);
}
errors++;
break outer2;
}
}
}
}
}
else {
const err40 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err40];
}
else {
vErrors.push(err40);
}
errors++;
}
}
if(data.components !== undefined){
let data17 = data.components;
if(Array.isArray(data17)){
const len3 = data17.length;
for(let i6=0; i6<len3; i6++){
let data18 = data17[i6];
if(data18 && typeof data18 == "object" && !Array.isArray(data18)){
if(data18.type === undefined){
const err41 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err41];
}
else {
vErrors.push(err41);
}
errors++;
}
if(data18.accessLevel === undefined){
const err42 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err42];
}
else {
vErrors.push(err42);
}
errors++;
}
if(data18.path === undefined){
const err43 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err43];
}
else {
vErrors.push(err43);
}
errors++;
}
if(data18.label === undefined){
const err44 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "label"},message:"must have required property '"+"label"+"'"};
if(vErrors === null){
vErrors = [err44];
}
else {
vErrors.push(err44);
}
errors++;
}
if(data18.type !== undefined){
let data19 = data18.type;
if(typeof data19 !== "string"){
const err45 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err45];
}
else {
vErrors.push(err45);
}
errors++;
}
if(!(((((((((data19 === "sidebar") || (data19 === "widget")) || (data19 === "timeoff.tab")) || (data19 === "schedule.tab")) || (data19 === "approvals.tab")) || (data19 === "reports.tab")) || (data19 === "activity.tab")) || (data19 === "team.tab")) || (data19 === "projects.tab"))){
const err46 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/enum",keyword:"enum",params:{allowedValues: schema32.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err46];
}
else {
vErrors.push(err46);
}
errors++;
}
}
if(data18.options !== undefined){
let data20 = data18.options;
if(!(data20 && typeof data20 == "object" && !Array.isArray(data20))){
const err47 = {instancePath:instancePath+"/components/" + i6+"/options",schemaPath:"#/definitions/component/properties/options/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err47];
}
else {
vErrors.push(err47);
}
errors++;
}
}
if(data18.label !== undefined){
if(typeof data18.label !== "string"){
const err48 = {instancePath:instancePath+"/components/" + i6+"/label",schemaPath:"#/definitions/component/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err48];
}
else {
vErrors.push(err48);
}
errors++;
}
}
if(data18.accessLevel !== undefined){
let data22 = data18.accessLevel;
if(typeof data22 !== "string"){
const err49 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err49];
}
else {
vErrors.push(err49);
}
errors++;
}
if(!((data22 === "ADMINS") || (data22 === "EVERYONE"))){
const err50 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema32.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err50];
}
else {
vErrors.push(err50);
}
errors++;
}
}
if(data18.path !== undefined){
let data23 = data18.path;
if(typeof data23 === "string"){
if(func2(data23) < 1){
const err51 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err51];
}
else {
vErrors.push(err51);
}
errors++;
}
}
else {
const err52 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err52];
}
else {
vErrors.push(err52);
}
errors++;
}
}
if(data18.iconPath !== undefined){
if(typeof data18.iconPath !== "string"){
const err53 = {instancePath:instancePath+"/components/" + i6+"/iconPath",schemaPath:"#/definitions/component/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err53];
}
else {
vErrors.push(err53);
}
errors++;
}
}
if(data18.width !== undefined){
let data25 = data18.width;
if(!((typeof data25 == "number") && (!(data25 % 1) && !isNaN(data25)))){
const err54 = {instancePath:instancePath+"/components/" + i6+"/width",schemaPath:"#/definitions/component/properties/width/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err54];
}
else {
vErrors.push(err54);
}
errors++;
}
}
if(data18.height !== undefined){
let data26 = data18.height;
if(!((typeof data26 == "number") && (!(data26 % 1) && !isNaN(data26)))){
const err55 = {instancePath:instancePath+"/components/" + i6+"/height",schemaPath:"#/definitions/component/properties/height/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err55];
}
else {
vErrors.push(err55);
}
errors++;
}
}
}
else {
const err56 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err56];
}
else {
vErrors.push(err56);
}
errors++;
}
}
let i7 = data17.length;
let j3;
if(i7 > 1){
outer3:
for(;i7--;){
for(j3 = i7; j3--;){
if(func0(data17[i7], data17[j3])){
const err57 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/uniqueItems",keyword:"uniqueItems",params:{i: i7, j: j3},message:"must NOT have duplicate items (items ## "+j3+" and "+i7+" are identical)"};
if(vErrors === null){
vErrors = [err57];
}
else {
vErrors.push(err57);
}
errors++;
break outer3;
}
}
}
}
}
else {
const err58 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err58];
}
else {
vErrors.push(err58);
}
errors++;
}
}
if(data.settings !== undefined){
let data27 = data.settings;
const _errs61 = errors;
let valid22 = false;
const _errs62 = errors;
if(typeof data27 === "string"){
if(func2(data27) < 1){
const err59 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err59];
}
else {
vErrors.push(err59);
}
errors++;
}
}
else {
const err60 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err60];
}
else {
vErrors.push(err60);
}
errors++;
}
var _valid0 = _errs62 === errors;
valid22 = valid22 || _valid0;
if(!valid22){
const _errs65 = errors;
if(!(validate18(data27, {instancePath:instancePath+"/settings",parentData:data,parentDataProperty:"settings",rootData}))){
vErrors = vErrors === null ? validate18.errors : vErrors.concat(validate18.errors);
errors = vErrors.length;
}
var _valid0 = _errs65 === errors;
valid22 = valid22 || _valid0;
}
if(!valid22){
const err61 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/anyOf",keyword:"anyOf",params:{},message:"must match a schema in anyOf"};
if(vErrors === null){
vErrors = [err61];
}
else {
vErrors.push(err61);
}
errors++;
}
else {
errors = _errs61;
if(vErrors !== null){
if(_errs61){
vErrors.length = _errs61;
}
else {
vErrors = null;
}
}
}
}
}
else {
const err62 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err62];
}
else {
vErrors.push(err62);
}
errors++;
}
validate17.errors = vErrors;
return errors === 0;
}

export const validateManifest1_4 = validate24;
const schema41 = {"$schema":"http://json-schema.org/draft-04/schema#","type":"object","version":"1.4","definitions":{"url":{"format":"uri","pattern":"^https?://"},"webhook":{"type":"object","properties":{"event":{"type":"string","enum":["NEW_PROJECT","NEW_TASK","NEW_CLIENT","NEW_TAG","NEW_TIMER_STARTED","TIMER_STOPPED","TIME_ENTRY_UPDATED","TIME_ENTRY_DELETED","NEW_TIME_ENTRY","NEW_INVOICE","INVOICE_UPDATED","USER_JOINED_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_ACTIVATED_ON_WORKSPACE","NEW_APPROVAL_REQUEST","APPROVAL_REQUEST_STATUS_UPDATED","TIME_OFF_REQUESTED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_WITHDRAWN","BALANCE_UPDATED"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]},"lifecycle":{"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]},"scope":{"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]},"component":{"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab","invoices.action"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]},"setting":{"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]},"settingsHeader":{"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]},"settingsGroup":{"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]},"settingsTab":{"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]},"settings":{"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]},"selfHostedSettings":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."},"minimalSubscriptionPlan":{"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]}},"properties":{"schemaVersion":{"description":"All JSON schemes will be versioned and this field specifies which version will be used to validate JSON manifest. If no 'schemaVersion' is defined, latest JSON schema version will be used.","type":["string","integer"],"minLength":1,"minimum":1},"key":{"type":"string","minLength":2,"maxLength":50,"description":"Serves as addon identifier. All addons must have unique key."},"name":{"type":"string","minLength":1,"maxLength":50,"description":"Addon name"},"baseUrl":{"$ref":"#/definitions/url","description":"Base url on which addon app is hosted. This url with 'path' from the following entities is used when constructing urls for webhooks, components, lifecycle hooks, etc.","example":["https://addon-address.example.com/"]},"minimalSubscriptionPlan":{"$ref":"#/definitions/minimalSubscriptionPlan","description":"Minimal Clockify's subscription plan that is required for addon. This plan is used when checking if user's current plan is at least equal to the plan required by addon.","example":["PRO"]},"scopes":{"type":"array","uniqueItems":true,"description":"API scopes that addon is using.","items":{"$ref":"#/definitions/scope","example":["PROJECT_READ"]}},"description":{"type":"string","description":"Brief description of given addon functionalities and purpose."},"iconPath":{"type":"string","description":"Path to addon icon. Path is part of the url where image icon is being hosted. Full url is constructed by concatenating addon 'baseUrl' and path."},"lifecycle":{"type":"array","uniqueItems":true,"description":"List of defined lifecycle hooks for given addon.","items":{"$ref":"#/definitions/lifecycle"}},"webhooks":{"type":"array","uniqueItems":true,"description":"List of defined webhooks for given addon.","items":{"$ref":"#/definitions/webhook"}},"components":{"type":"array","description":"List of defined components for given addon.","uniqueItems":true,"items":{"$ref":"#/definitions/component"}},"settings":{"anyOf":[{"$ref":"#/definitions/selfHostedSettings"},{"$ref":"#/definitions/settings"}]}},"required":["key","name","baseUrl","minimalSubscriptionPlan"]};
const schema42 = {"format":"uri","pattern":"^https?://"};
const schema43 = {"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]};
const schema44 = {"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]};
const schema45 = {"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]};
const schema46 = {"type":"object","properties":{"event":{"type":"string","enum":["NEW_PROJECT","NEW_TASK","NEW_CLIENT","NEW_TAG","NEW_TIMER_STARTED","TIMER_STOPPED","TIME_ENTRY_UPDATED","TIME_ENTRY_DELETED","NEW_TIME_ENTRY","NEW_INVOICE","INVOICE_UPDATED","USER_JOINED_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_ACTIVATED_ON_WORKSPACE","NEW_APPROVAL_REQUEST","APPROVAL_REQUEST_STATUS_UPDATED","TIME_OFF_REQUESTED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_WITHDRAWN","BALANCE_UPDATED"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]};
const schema47 = {"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab","invoices.action"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]};
const schema48 = {"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."};
const schema49 = {"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]};
const schema50 = {"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]};
const schema51 = {"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]};
const schema54 = {"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]};
const schema52 = {"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]};

function validate27(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.title === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.settings === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "settings"},message:"must have required property '"+"settings"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
else {
const err4 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
if(data.title !== undefined){
let data1 = data.title;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err5 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
else {
const err6 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err7 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
if(data.header !== undefined){
let data3 = data.header;
if(data3 && typeof data3 == "object" && !Array.isArray(data3)){
if(data3.title === undefined){
const err8 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
if(data3.title !== undefined){
let data4 = data3.title;
if(typeof data4 === "string"){
if(func2(data4) < 1){
const err9 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
else {
const err10 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
}
else {
const err11 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
if(data.settings !== undefined){
let data5 = data.settings;
if(Array.isArray(data5)){
if(data5.length < 1){
const err12 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(data6 && typeof data6 == "object" && !Array.isArray(data6)){
if(data6.id === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data6.name === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data6.accessLevel === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data6.type === undefined){
const err16 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
if(data6.value === undefined){
const err17 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(data6.id !== undefined){
let data7 = data6.id;
if(typeof data7 === "string"){
if(func2(data7) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data6.name !== undefined){
let data8 = data6.name;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err20 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
else {
const err21 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data6.description !== undefined){
if(typeof data6.description !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i0+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data6.placeholder !== undefined){
if(typeof data6.placeholder !== "string"){
const err23 = {instancePath:instancePath+"/settings/" + i0+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data6.accessLevel !== undefined){
let data11 = data6.accessLevel;
if(typeof data11 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((data11 === "ADMINS") || (data11 === "EVERYONE"))){
const err25 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema54.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data6.type !== undefined){
let data12 = data6.type;
if(typeof data12 !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
if(!((((((((data12 === "TXT") || (data12 === "NUMBER")) || (data12 === "DROPDOWN_SINGLE")) || (data12 === "DROPDOWN_MULTIPLE")) || (data12 === "CHECKBOX")) || (data12 === "LINK")) || (data12 === "USER_DROPDOWN_SINGLE")) || (data12 === "USER_DROPDOWN_MULTIPLE"))){
const err27 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema54.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
}
if(data6.key !== undefined){
if(typeof data6.key !== "string"){
const err28 = {instancePath:instancePath+"/settings/" + i0+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(data6.value !== undefined){
let data14 = data6.value;
if((((typeof data14 !== "string") && (!(typeof data14 == "number"))) && (!(Array.isArray(data14)))) && (typeof data14 !== "boolean")){
const err29 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema54.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
if(typeof data14 === "string"){
if(func2(data14) < 1){
const err30 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(Array.isArray(data14)){
if(data14.length < 1){
const err31 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
}
if(data6.allowedValues !== undefined){
if(!(Array.isArray(data6.allowedValues))){
const err32 = {instancePath:instancePath+"/settings/" + i0+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data6.required !== undefined){
if(typeof data6.required !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i0+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
if(data6.copyable !== undefined){
if(typeof data6.copyable !== "boolean"){
const err34 = {instancePath:instancePath+"/settings/" + i0+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
if(data6.readOnly !== undefined){
if(typeof data6.readOnly !== "boolean"){
const err35 = {instancePath:instancePath+"/settings/" + i0+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
}
else {
const err37 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
validate27.errors = vErrors;
return errors === 0;
}


function validate26(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err2 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
else {
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
if(data.name !== undefined){
let data1 = data.name;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err4 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
else {
const err5 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(data.header !== undefined){
let data2 = data.header;
if(data2 && typeof data2 == "object" && !Array.isArray(data2)){
if(data2.title === undefined){
const err6 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
if(data2.title !== undefined){
let data3 = data2.title;
if(typeof data3 === "string"){
if(func2(data3) < 1){
const err7 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
else {
const err8 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
}
else {
const err9 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.groups !== undefined){
let data4 = data.groups;
if(Array.isArray(data4)){
const len0 = data4.length;
for(let i0=0; i0<len0; i0++){
if(!(validate27(data4[i0], {instancePath:instancePath+"/groups/" + i0,parentData:data4,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate27.errors : vErrors.concat(validate27.errors);
errors = vErrors.length;
}
}
}
else {
const err10 = {instancePath:instancePath+"/groups",schemaPath:"#/properties/groups/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
if(data.settings !== undefined){
let data6 = data.settings;
if(Array.isArray(data6)){
const len1 = data6.length;
for(let i1=0; i1<len1; i1++){
let data7 = data6[i1];
if(data7 && typeof data7 == "object" && !Array.isArray(data7)){
if(data7.id === undefined){
const err11 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
if(data7.name === undefined){
const err12 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
if(data7.accessLevel === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data7.type === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data7.value === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data7.id !== undefined){
let data8 = data7.id;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err16 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
else {
const err17 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
}
if(data7.name !== undefined){
let data9 = data7.name;
if(typeof data9 === "string"){
if(func2(data9) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data7.description !== undefined){
if(typeof data7.description !== "string"){
const err20 = {instancePath:instancePath+"/settings/" + i1+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data7.placeholder !== undefined){
if(typeof data7.placeholder !== "string"){
const err21 = {instancePath:instancePath+"/settings/" + i1+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data7.accessLevel !== undefined){
let data12 = data7.accessLevel;
if(typeof data12 !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
if(!((data12 === "ADMINS") || (data12 === "EVERYONE"))){
const err23 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema54.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data7.type !== undefined){
let data13 = data7.type;
if(typeof data13 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((((((((data13 === "TXT") || (data13 === "NUMBER")) || (data13 === "DROPDOWN_SINGLE")) || (data13 === "DROPDOWN_MULTIPLE")) || (data13 === "CHECKBOX")) || (data13 === "LINK")) || (data13 === "USER_DROPDOWN_SINGLE")) || (data13 === "USER_DROPDOWN_MULTIPLE"))){
const err25 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema54.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data7.key !== undefined){
if(typeof data7.key !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i1+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data7.value !== undefined){
let data15 = data7.value;
if((((typeof data15 !== "string") && (!(typeof data15 == "number"))) && (!(Array.isArray(data15)))) && (typeof data15 !== "boolean")){
const err27 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema54.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(typeof data15 === "string"){
if(func2(data15) < 1){
const err28 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(Array.isArray(data15)){
if(data15.length < 1){
const err29 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
}
if(data7.allowedValues !== undefined){
if(!(Array.isArray(data7.allowedValues))){
const err30 = {instancePath:instancePath+"/settings/" + i1+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(data7.required !== undefined){
if(typeof data7.required !== "boolean"){
const err31 = {instancePath:instancePath+"/settings/" + i1+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data7.copyable !== undefined){
if(typeof data7.copyable !== "boolean"){
const err32 = {instancePath:instancePath+"/settings/" + i1+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data7.readOnly !== undefined){
if(typeof data7.readOnly !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i1+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
}
else {
const err34 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
}
else {
const err35 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
validate26.errors = vErrors;
return errors === 0;
}


function validate25(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.tabs === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "tabs"},message:"must have required property '"+"tabs"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.tabs !== undefined){
let data0 = data.tabs;
if(Array.isArray(data0)){
if(data0.length < 1){
const err1 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
const len0 = data0.length;
for(let i0=0; i0<len0; i0++){
if(!(validate26(data0[i0], {instancePath:instancePath+"/tabs/" + i0,parentData:data0,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate26.errors : vErrors.concat(validate26.errors);
errors = vErrors.length;
}
}
}
else {
const err2 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
}
else {
const err3 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
validate25.errors = vErrors;
return errors === 0;
}


function validate24(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.key === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "key"},message:"must have required property '"+"key"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.baseUrl === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "baseUrl"},message:"must have required property '"+"baseUrl"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.minimalSubscriptionPlan === undefined){
const err3 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "minimalSubscriptionPlan"},message:"must have required property '"+"minimalSubscriptionPlan"+"'"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
if(data.schemaVersion !== undefined){
let data0 = data.schemaVersion;
if((typeof data0 !== "string") && (!((typeof data0 == "number") && (!(data0 % 1) && !isNaN(data0))))){
const err4 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/type",keyword:"type",params:{type: schema41.properties.schemaVersion.type},message:"must be string,integer"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
if(typeof data0 == "number"){
if(data0 < 1 || isNaN(data0)){
const err5 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minimum",keyword:"minimum",params:{comparison: ">=", limit: 1},message:"must be >= 1"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err6 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
}
if(data.key !== undefined){
let data1 = data.key;
if(typeof data1 === "string"){
if(func2(data1) > 50){
const err7 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
if(func2(data1) < 2){
const err8 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/minLength",keyword:"minLength",params:{limit: 2},message:"must NOT have fewer than 2 characters"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
else {
const err9 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.name !== undefined){
let data2 = data.name;
if(typeof data2 === "string"){
if(func2(data2) > 50){
const err10 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
if(func2(data2) < 1){
const err11 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
else {
const err12 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
}
if(data.baseUrl !== undefined){
let data3 = data.baseUrl;
if(typeof data3 === "string"){
if(!pattern0.test(data3)){
const err13 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/pattern",keyword:"pattern",params:{pattern: "^https?://"},message:"must match pattern \""+"^https?://"+"\""};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(!(formats0.validate(data3))){
const err14 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/format",keyword:"format",params:{format: "uri"},message:"must match format \""+"uri"+"\""};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
}
}
if(data.minimalSubscriptionPlan !== undefined){
let data4 = data.minimalSubscriptionPlan;
if(typeof data4 !== "string"){
const err15 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(!(((((data4 === "FREE") || (data4 === "BASIC")) || (data4 === "STANDARD")) || (data4 === "PRO")) || (data4 === "ENTERPRISE"))){
const err16 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/enum",keyword:"enum",params:{allowedValues: schema43.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
if(data.scopes !== undefined){
let data5 = data.scopes;
if(Array.isArray(data5)){
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(typeof data6 !== "string"){
const err17 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(!((((((((((((((((((((((((((((((data6 === "CLIENT_READ") || (data6 === "CLIENT_WRITE")) || (data6 === "PROJECT_READ")) || (data6 === "PROJECT_WRITE")) || (data6 === "TAG_READ")) || (data6 === "TAG_WRITE")) || (data6 === "TASK_READ")) || (data6 === "TASK_WRITE")) || (data6 === "TIME_ENTRY_READ")) || (data6 === "TIME_ENTRY_WRITE")) || (data6 === "EXPENSE_READ")) || (data6 === "EXPENSE_WRITE")) || (data6 === "INVOICE_READ")) || (data6 === "INVOICE_WRITE")) || (data6 === "USER_READ")) || (data6 === "USER_WRITE")) || (data6 === "GROUP_READ")) || (data6 === "GROUP_WRITE")) || (data6 === "WORKSPACE_READ")) || (data6 === "WORKSPACE_WRITE")) || (data6 === "CUSTOM_FIELDS_READ")) || (data6 === "CUSTOM_FIELDS_WRITE")) || (data6 === "APPROVAL_READ")) || (data6 === "APPROVAL_WRITE")) || (data6 === "SCHEDULING_READ")) || (data6 === "SCHEDULING_WRITE")) || (data6 === "REPORTS_READ")) || (data6 === "REPORTS_WRITE")) || (data6 === "TIME_OFF_READ")) || (data6 === "TIME_OFF_WRITE"))){
const err18 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/enum",keyword:"enum",params:{allowedValues: schema44.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
let i1 = data5.length;
let j0;
if(i1 > 1){
outer0:
for(;i1--;){
for(j0 = i1; j0--;){
if(func0(data5[i1], data5[j0])){
const err19 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/uniqueItems",keyword:"uniqueItems",params:{i: i1, j: j0},message:"must NOT have duplicate items (items ## "+j0+" and "+i1+" are identical)"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
break outer0;
}
}
}
}
}
else {
const err20 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err21 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data.iconPath !== undefined){
if(typeof data.iconPath !== "string"){
const err22 = {instancePath:instancePath+"/iconPath",schemaPath:"#/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data.lifecycle !== undefined){
let data9 = data.lifecycle;
if(Array.isArray(data9)){
const len1 = data9.length;
for(let i2=0; i2<len1; i2++){
let data10 = data9[i2];
if(data10 && typeof data10 == "object" && !Array.isArray(data10)){
if(data10.path === undefined){
const err23 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
if(data10.type === undefined){
const err24 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(data10.path !== undefined){
let data11 = data10.path;
if(typeof data11 === "string"){
if(func2(data11) < 1){
const err25 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
else {
const err26 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data10.type !== undefined){
let data12 = data10.type;
if(typeof data12 !== "string"){
const err27 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(!((((data12 === "INSTALLED") || (data12 === "DELETED")) || (data12 === "SETTINGS_UPDATED")) || (data12 === "STATUS_CHANGED"))){
const err28 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/enum",keyword:"enum",params:{allowedValues: schema45.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
}
else {
const err29 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
let i3 = data9.length;
let j1;
if(i3 > 1){
outer1:
for(;i3--;){
for(j1 = i3; j1--;){
if(func0(data9[i3], data9[j1])){
const err30 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/uniqueItems",keyword:"uniqueItems",params:{i: i3, j: j1},message:"must NOT have duplicate items (items ## "+j1+" and "+i3+" are identical)"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
break outer1;
}
}
}
}
}
else {
const err31 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data.webhooks !== undefined){
let data13 = data.webhooks;
if(Array.isArray(data13)){
const len2 = data13.length;
for(let i4=0; i4<len2; i4++){
let data14 = data13[i4];
if(data14 && typeof data14 == "object" && !Array.isArray(data14)){
if(data14.event === undefined){
const err32 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "event"},message:"must have required property '"+"event"+"'"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
if(data14.path === undefined){
const err33 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
if(data14.event !== undefined){
let data15 = data14.event;
if(typeof data15 !== "string"){
const err34 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
if(!((((((((((((((((((((((data15 === "NEW_PROJECT") || (data15 === "NEW_TASK")) || (data15 === "NEW_CLIENT")) || (data15 === "NEW_TAG")) || (data15 === "NEW_TIMER_STARTED")) || (data15 === "TIMER_STOPPED")) || (data15 === "TIME_ENTRY_UPDATED")) || (data15 === "TIME_ENTRY_DELETED")) || (data15 === "NEW_TIME_ENTRY")) || (data15 === "NEW_INVOICE")) || (data15 === "INVOICE_UPDATED")) || (data15 === "USER_JOINED_WORKSPACE")) || (data15 === "USER_DELETED_FROM_WORKSPACE")) || (data15 === "USER_DEACTIVATED_ON_WORKSPACE")) || (data15 === "USER_ACTIVATED_ON_WORKSPACE")) || (data15 === "NEW_APPROVAL_REQUEST")) || (data15 === "APPROVAL_REQUEST_STATUS_UPDATED")) || (data15 === "TIME_OFF_REQUESTED")) || (data15 === "TIME_OFF_REQUEST_APPROVED")) || (data15 === "TIME_OFF_REQUEST_REJECTED")) || (data15 === "TIME_OFF_REQUEST_WITHDRAWN")) || (data15 === "BALANCE_UPDATED"))){
const err35 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/enum",keyword:"enum",params:{allowedValues: schema46.properties.event.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
if(data14.path !== undefined){
let data16 = data14.path;
if(typeof data16 === "string"){
if(func2(data16) < 1){
const err36 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
else {
const err37 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
}
let i5 = data13.length;
let j2;
if(i5 > 1){
outer2:
for(;i5--;){
for(j2 = i5; j2--;){
if(func0(data13[i5], data13[j2])){
const err39 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/uniqueItems",keyword:"uniqueItems",params:{i: i5, j: j2},message:"must NOT have duplicate items (items ## "+j2+" and "+i5+" are identical)"};
if(vErrors === null){
vErrors = [err39];
}
else {
vErrors.push(err39);
}
errors++;
break outer2;
}
}
}
}
}
else {
const err40 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err40];
}
else {
vErrors.push(err40);
}
errors++;
}
}
if(data.components !== undefined){
let data17 = data.components;
if(Array.isArray(data17)){
const len3 = data17.length;
for(let i6=0; i6<len3; i6++){
let data18 = data17[i6];
if(data18 && typeof data18 == "object" && !Array.isArray(data18)){
if(data18.type === undefined){
const err41 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err41];
}
else {
vErrors.push(err41);
}
errors++;
}
if(data18.accessLevel === undefined){
const err42 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err42];
}
else {
vErrors.push(err42);
}
errors++;
}
if(data18.path === undefined){
const err43 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err43];
}
else {
vErrors.push(err43);
}
errors++;
}
if(data18.label === undefined){
const err44 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "label"},message:"must have required property '"+"label"+"'"};
if(vErrors === null){
vErrors = [err44];
}
else {
vErrors.push(err44);
}
errors++;
}
if(data18.type !== undefined){
let data19 = data18.type;
if(typeof data19 !== "string"){
const err45 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err45];
}
else {
vErrors.push(err45);
}
errors++;
}
if(!((((((((((data19 === "sidebar") || (data19 === "widget")) || (data19 === "timeoff.tab")) || (data19 === "schedule.tab")) || (data19 === "approvals.tab")) || (data19 === "reports.tab")) || (data19 === "activity.tab")) || (data19 === "team.tab")) || (data19 === "projects.tab")) || (data19 === "invoices.action"))){
const err46 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/enum",keyword:"enum",params:{allowedValues: schema47.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err46];
}
else {
vErrors.push(err46);
}
errors++;
}
}
if(data18.options !== undefined){
let data20 = data18.options;
if(!(data20 && typeof data20 == "object" && !Array.isArray(data20))){
const err47 = {instancePath:instancePath+"/components/" + i6+"/options",schemaPath:"#/definitions/component/properties/options/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err47];
}
else {
vErrors.push(err47);
}
errors++;
}
}
if(data18.label !== undefined){
if(typeof data18.label !== "string"){
const err48 = {instancePath:instancePath+"/components/" + i6+"/label",schemaPath:"#/definitions/component/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err48];
}
else {
vErrors.push(err48);
}
errors++;
}
}
if(data18.accessLevel !== undefined){
let data22 = data18.accessLevel;
if(typeof data22 !== "string"){
const err49 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err49];
}
else {
vErrors.push(err49);
}
errors++;
}
if(!((data22 === "ADMINS") || (data22 === "EVERYONE"))){
const err50 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema47.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err50];
}
else {
vErrors.push(err50);
}
errors++;
}
}
if(data18.path !== undefined){
let data23 = data18.path;
if(typeof data23 === "string"){
if(func2(data23) < 1){
const err51 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err51];
}
else {
vErrors.push(err51);
}
errors++;
}
}
else {
const err52 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err52];
}
else {
vErrors.push(err52);
}
errors++;
}
}
if(data18.iconPath !== undefined){
if(typeof data18.iconPath !== "string"){
const err53 = {instancePath:instancePath+"/components/" + i6+"/iconPath",schemaPath:"#/definitions/component/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err53];
}
else {
vErrors.push(err53);
}
errors++;
}
}
if(data18.width !== undefined){
let data25 = data18.width;
if(!((typeof data25 == "number") && (!(data25 % 1) && !isNaN(data25)))){
const err54 = {instancePath:instancePath+"/components/" + i6+"/width",schemaPath:"#/definitions/component/properties/width/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err54];
}
else {
vErrors.push(err54);
}
errors++;
}
}
if(data18.height !== undefined){
let data26 = data18.height;
if(!((typeof data26 == "number") && (!(data26 % 1) && !isNaN(data26)))){
const err55 = {instancePath:instancePath+"/components/" + i6+"/height",schemaPath:"#/definitions/component/properties/height/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err55];
}
else {
vErrors.push(err55);
}
errors++;
}
}
}
else {
const err56 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err56];
}
else {
vErrors.push(err56);
}
errors++;
}
}
let i7 = data17.length;
let j3;
if(i7 > 1){
outer3:
for(;i7--;){
for(j3 = i7; j3--;){
if(func0(data17[i7], data17[j3])){
const err57 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/uniqueItems",keyword:"uniqueItems",params:{i: i7, j: j3},message:"must NOT have duplicate items (items ## "+j3+" and "+i7+" are identical)"};
if(vErrors === null){
vErrors = [err57];
}
else {
vErrors.push(err57);
}
errors++;
break outer3;
}
}
}
}
}
else {
const err58 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err58];
}
else {
vErrors.push(err58);
}
errors++;
}
}
if(data.settings !== undefined){
let data27 = data.settings;
const _errs61 = errors;
let valid22 = false;
const _errs62 = errors;
if(typeof data27 === "string"){
if(func2(data27) < 1){
const err59 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err59];
}
else {
vErrors.push(err59);
}
errors++;
}
}
else {
const err60 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err60];
}
else {
vErrors.push(err60);
}
errors++;
}
var _valid0 = _errs62 === errors;
valid22 = valid22 || _valid0;
if(!valid22){
const _errs65 = errors;
if(!(validate25(data27, {instancePath:instancePath+"/settings",parentData:data,parentDataProperty:"settings",rootData}))){
vErrors = vErrors === null ? validate25.errors : vErrors.concat(validate25.errors);
errors = vErrors.length;
}
var _valid0 = _errs65 === errors;
valid22 = valid22 || _valid0;
}
if(!valid22){
const err61 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/anyOf",keyword:"anyOf",params:{},message:"must match a schema in anyOf"};
if(vErrors === null){
vErrors = [err61];
}
else {
vErrors.push(err61);
}
errors++;
}
else {
errors = _errs61;
if(vErrors !== null){
if(_errs61){
vErrors.length = _errs61;
}
else {
vErrors = null;
}
}
}
}
}
else {
const err62 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err62];
}
else {
vErrors.push(err62);
}
errors++;
}
validate24.errors = vErrors;
return errors === 0;
}

export const validateManifest1_5 = validate31;
const schema56 = {"$schema":"http://json-schema.org/draft-04/schema#","type":"object","version":"1.5","definitions":{"url":{"format":"uri","pattern":"^https?://"},"webhook":{"type":"object","properties":{"event":{"type":"string","enum":["APPROVAL_REQUEST_STATUS_UPDATED","ASSIGNMENT_CREATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED","ASSIGNMENT_UPDATED","BALANCE_UPDATED","BILLABLE_RATE_UPDATED","CLIENT_DELETED","CLIENT_UPDATED","COST_RATE_UPDATED","EXPENSE_CREATED","EXPENSE_DELETED","EXPENSE_RESTORED","EXPENSE_UPDATED","INVOICE_UPDATED","LIMITED_USERS_ADDED_TO_WORKSPACE","NEW_APPROVAL_REQUEST","NEW_CLIENT","NEW_INVOICE","NEW_PROJECT","NEW_TAG","NEW_TASK","NEW_TIME_ENTRY","NEW_TIMER_STARTED","PROJECT_DELETED","PROJECT_UPDATED","TAG_DELETED","TAG_UPDATED","TASK_DELETED","TASK_UPDATED","TIME_ENTRY_DELETED","TIME_ENTRY_RESTORED","TIME_ENTRY_SPLIT","TIME_ENTRY_UPDATED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_UPDATED","TIME_OFF_REQUEST_WITHDRAWN","TIME_OFF_REQUESTED","TIMER_STOPPED","USER_ACTIVATED_ON_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_EMAIL_CHANGED","USER_GROUP_CREATED","USER_GROUP_DELETED","USER_GROUP_UPDATED","USER_JOINED_WORKSPACE","USER_UPDATED","USERS_INVITED_TO_WORKSPACE"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]},"lifecycle":{"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]},"scope":{"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]},"component":{"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab","invoices.action"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]},"setting":{"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]},"settingsHeader":{"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]},"settingsGroup":{"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]},"settingsTab":{"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]},"settings":{"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]},"selfHostedSettings":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."},"minimalSubscriptionPlan":{"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]}},"properties":{"schemaVersion":{"description":"All JSON schemes will be versioned and this field specifies which version will be used to validate JSON manifest. If no 'schemaVersion' is defined, latest JSON schema version will be used.","type":["string","integer"],"minLength":1,"minimum":1},"key":{"type":"string","minLength":2,"maxLength":50,"description":"Serves as addon identifier. All addons must have unique key."},"name":{"type":"string","minLength":1,"maxLength":50,"description":"Addon name"},"baseUrl":{"$ref":"#/definitions/url","description":"Base url on which addon app is hosted. This url with 'path' from the following entities is used when constructing urls for webhooks, components, lifecycle hooks, etc.","example":["https://addon-address.example.com/"]},"minimalSubscriptionPlan":{"$ref":"#/definitions/minimalSubscriptionPlan","description":"Minimal Clockify's subscription plan that is required for addon. This plan is used when checking if user's current plan is at least equal to the plan required by addon.","example":["PRO"]},"scopes":{"type":"array","uniqueItems":true,"description":"API scopes that addon is using.","items":{"$ref":"#/definitions/scope","example":["PROJECT_READ"]}},"description":{"type":"string","description":"Brief description of given addon functionalities and purpose."},"iconPath":{"type":"string","description":"Path to addon icon. Path is part of the url where image icon is being hosted. Full url is constructed by concatenating addon 'baseUrl' and path."},"lifecycle":{"type":"array","uniqueItems":true,"description":"List of defined lifecycle hooks for given addon.","items":{"$ref":"#/definitions/lifecycle"}},"webhooks":{"type":"array","uniqueItems":true,"description":"List of defined webhooks for given addon.","items":{"$ref":"#/definitions/webhook"}},"components":{"type":"array","description":"List of defined components for given addon.","uniqueItems":true,"items":{"$ref":"#/definitions/component"}},"settings":{"anyOf":[{"$ref":"#/definitions/selfHostedSettings"},{"$ref":"#/definitions/settings"}]}},"required":["key","name","baseUrl","minimalSubscriptionPlan"]};
const schema57 = {"format":"uri","pattern":"^https?://"};
const schema58 = {"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]};
const schema59 = {"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]};
const schema60 = {"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]};
const schema61 = {"type":"object","properties":{"event":{"type":"string","enum":["APPROVAL_REQUEST_STATUS_UPDATED","ASSIGNMENT_CREATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED","ASSIGNMENT_UPDATED","BALANCE_UPDATED","BILLABLE_RATE_UPDATED","CLIENT_DELETED","CLIENT_UPDATED","COST_RATE_UPDATED","EXPENSE_CREATED","EXPENSE_DELETED","EXPENSE_RESTORED","EXPENSE_UPDATED","INVOICE_UPDATED","LIMITED_USERS_ADDED_TO_WORKSPACE","NEW_APPROVAL_REQUEST","NEW_CLIENT","NEW_INVOICE","NEW_PROJECT","NEW_TAG","NEW_TASK","NEW_TIME_ENTRY","NEW_TIMER_STARTED","PROJECT_DELETED","PROJECT_UPDATED","TAG_DELETED","TAG_UPDATED","TASK_DELETED","TASK_UPDATED","TIME_ENTRY_DELETED","TIME_ENTRY_RESTORED","TIME_ENTRY_SPLIT","TIME_ENTRY_UPDATED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_UPDATED","TIME_OFF_REQUEST_WITHDRAWN","TIME_OFF_REQUESTED","TIMER_STOPPED","USER_ACTIVATED_ON_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_EMAIL_CHANGED","USER_GROUP_CREATED","USER_GROUP_DELETED","USER_GROUP_UPDATED","USER_JOINED_WORKSPACE","USER_UPDATED","USERS_INVITED_TO_WORKSPACE"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]};
const schema62 = {"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab","invoices.action"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]};
const schema63 = {"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."};
const schema64 = {"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]};
const schema65 = {"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]};
const schema66 = {"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]};
const schema69 = {"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]};
const schema67 = {"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]};

function validate34(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.title === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.settings === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "settings"},message:"must have required property '"+"settings"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
else {
const err4 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
if(data.title !== undefined){
let data1 = data.title;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err5 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
else {
const err6 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err7 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
if(data.header !== undefined){
let data3 = data.header;
if(data3 && typeof data3 == "object" && !Array.isArray(data3)){
if(data3.title === undefined){
const err8 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
if(data3.title !== undefined){
let data4 = data3.title;
if(typeof data4 === "string"){
if(func2(data4) < 1){
const err9 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
else {
const err10 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
}
else {
const err11 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
if(data.settings !== undefined){
let data5 = data.settings;
if(Array.isArray(data5)){
if(data5.length < 1){
const err12 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(data6 && typeof data6 == "object" && !Array.isArray(data6)){
if(data6.id === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data6.name === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data6.accessLevel === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data6.type === undefined){
const err16 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
if(data6.value === undefined){
const err17 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(data6.id !== undefined){
let data7 = data6.id;
if(typeof data7 === "string"){
if(func2(data7) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data6.name !== undefined){
let data8 = data6.name;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err20 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
else {
const err21 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data6.description !== undefined){
if(typeof data6.description !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i0+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data6.placeholder !== undefined){
if(typeof data6.placeholder !== "string"){
const err23 = {instancePath:instancePath+"/settings/" + i0+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data6.accessLevel !== undefined){
let data11 = data6.accessLevel;
if(typeof data11 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((data11 === "ADMINS") || (data11 === "EVERYONE"))){
const err25 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema69.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data6.type !== undefined){
let data12 = data6.type;
if(typeof data12 !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
if(!((((((((data12 === "TXT") || (data12 === "NUMBER")) || (data12 === "DROPDOWN_SINGLE")) || (data12 === "DROPDOWN_MULTIPLE")) || (data12 === "CHECKBOX")) || (data12 === "LINK")) || (data12 === "USER_DROPDOWN_SINGLE")) || (data12 === "USER_DROPDOWN_MULTIPLE"))){
const err27 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema69.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
}
if(data6.key !== undefined){
if(typeof data6.key !== "string"){
const err28 = {instancePath:instancePath+"/settings/" + i0+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(data6.value !== undefined){
let data14 = data6.value;
if((((typeof data14 !== "string") && (!(typeof data14 == "number"))) && (!(Array.isArray(data14)))) && (typeof data14 !== "boolean")){
const err29 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema69.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
if(typeof data14 === "string"){
if(func2(data14) < 1){
const err30 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(Array.isArray(data14)){
if(data14.length < 1){
const err31 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
}
if(data6.allowedValues !== undefined){
if(!(Array.isArray(data6.allowedValues))){
const err32 = {instancePath:instancePath+"/settings/" + i0+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data6.required !== undefined){
if(typeof data6.required !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i0+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
if(data6.copyable !== undefined){
if(typeof data6.copyable !== "boolean"){
const err34 = {instancePath:instancePath+"/settings/" + i0+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
if(data6.readOnly !== undefined){
if(typeof data6.readOnly !== "boolean"){
const err35 = {instancePath:instancePath+"/settings/" + i0+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
}
else {
const err37 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
validate34.errors = vErrors;
return errors === 0;
}


function validate33(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err2 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
else {
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
if(data.name !== undefined){
let data1 = data.name;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err4 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
else {
const err5 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(data.header !== undefined){
let data2 = data.header;
if(data2 && typeof data2 == "object" && !Array.isArray(data2)){
if(data2.title === undefined){
const err6 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
if(data2.title !== undefined){
let data3 = data2.title;
if(typeof data3 === "string"){
if(func2(data3) < 1){
const err7 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
else {
const err8 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
}
else {
const err9 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.groups !== undefined){
let data4 = data.groups;
if(Array.isArray(data4)){
const len0 = data4.length;
for(let i0=0; i0<len0; i0++){
if(!(validate34(data4[i0], {instancePath:instancePath+"/groups/" + i0,parentData:data4,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate34.errors : vErrors.concat(validate34.errors);
errors = vErrors.length;
}
}
}
else {
const err10 = {instancePath:instancePath+"/groups",schemaPath:"#/properties/groups/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
if(data.settings !== undefined){
let data6 = data.settings;
if(Array.isArray(data6)){
const len1 = data6.length;
for(let i1=0; i1<len1; i1++){
let data7 = data6[i1];
if(data7 && typeof data7 == "object" && !Array.isArray(data7)){
if(data7.id === undefined){
const err11 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
if(data7.name === undefined){
const err12 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
if(data7.accessLevel === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data7.type === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data7.value === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data7.id !== undefined){
let data8 = data7.id;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err16 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
else {
const err17 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
}
if(data7.name !== undefined){
let data9 = data7.name;
if(typeof data9 === "string"){
if(func2(data9) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data7.description !== undefined){
if(typeof data7.description !== "string"){
const err20 = {instancePath:instancePath+"/settings/" + i1+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data7.placeholder !== undefined){
if(typeof data7.placeholder !== "string"){
const err21 = {instancePath:instancePath+"/settings/" + i1+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data7.accessLevel !== undefined){
let data12 = data7.accessLevel;
if(typeof data12 !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
if(!((data12 === "ADMINS") || (data12 === "EVERYONE"))){
const err23 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema69.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data7.type !== undefined){
let data13 = data7.type;
if(typeof data13 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((((((((data13 === "TXT") || (data13 === "NUMBER")) || (data13 === "DROPDOWN_SINGLE")) || (data13 === "DROPDOWN_MULTIPLE")) || (data13 === "CHECKBOX")) || (data13 === "LINK")) || (data13 === "USER_DROPDOWN_SINGLE")) || (data13 === "USER_DROPDOWN_MULTIPLE"))){
const err25 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema69.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data7.key !== undefined){
if(typeof data7.key !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i1+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data7.value !== undefined){
let data15 = data7.value;
if((((typeof data15 !== "string") && (!(typeof data15 == "number"))) && (!(Array.isArray(data15)))) && (typeof data15 !== "boolean")){
const err27 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema69.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(typeof data15 === "string"){
if(func2(data15) < 1){
const err28 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(Array.isArray(data15)){
if(data15.length < 1){
const err29 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
}
if(data7.allowedValues !== undefined){
if(!(Array.isArray(data7.allowedValues))){
const err30 = {instancePath:instancePath+"/settings/" + i1+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(data7.required !== undefined){
if(typeof data7.required !== "boolean"){
const err31 = {instancePath:instancePath+"/settings/" + i1+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data7.copyable !== undefined){
if(typeof data7.copyable !== "boolean"){
const err32 = {instancePath:instancePath+"/settings/" + i1+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data7.readOnly !== undefined){
if(typeof data7.readOnly !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i1+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
}
else {
const err34 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
}
else {
const err35 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
validate33.errors = vErrors;
return errors === 0;
}


function validate32(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.tabs === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "tabs"},message:"must have required property '"+"tabs"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.tabs !== undefined){
let data0 = data.tabs;
if(Array.isArray(data0)){
if(data0.length < 1){
const err1 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
const len0 = data0.length;
for(let i0=0; i0<len0; i0++){
if(!(validate33(data0[i0], {instancePath:instancePath+"/tabs/" + i0,parentData:data0,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate33.errors : vErrors.concat(validate33.errors);
errors = vErrors.length;
}
}
}
else {
const err2 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
}
else {
const err3 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
validate32.errors = vErrors;
return errors === 0;
}


function validate31(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.key === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "key"},message:"must have required property '"+"key"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.baseUrl === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "baseUrl"},message:"must have required property '"+"baseUrl"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.minimalSubscriptionPlan === undefined){
const err3 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "minimalSubscriptionPlan"},message:"must have required property '"+"minimalSubscriptionPlan"+"'"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
if(data.schemaVersion !== undefined){
let data0 = data.schemaVersion;
if((typeof data0 !== "string") && (!((typeof data0 == "number") && (!(data0 % 1) && !isNaN(data0))))){
const err4 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/type",keyword:"type",params:{type: schema56.properties.schemaVersion.type},message:"must be string,integer"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
if(typeof data0 == "number"){
if(data0 < 1 || isNaN(data0)){
const err5 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minimum",keyword:"minimum",params:{comparison: ">=", limit: 1},message:"must be >= 1"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err6 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
}
if(data.key !== undefined){
let data1 = data.key;
if(typeof data1 === "string"){
if(func2(data1) > 50){
const err7 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
if(func2(data1) < 2){
const err8 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/minLength",keyword:"minLength",params:{limit: 2},message:"must NOT have fewer than 2 characters"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
else {
const err9 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.name !== undefined){
let data2 = data.name;
if(typeof data2 === "string"){
if(func2(data2) > 50){
const err10 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
if(func2(data2) < 1){
const err11 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
else {
const err12 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
}
if(data.baseUrl !== undefined){
let data3 = data.baseUrl;
if(typeof data3 === "string"){
if(!pattern0.test(data3)){
const err13 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/pattern",keyword:"pattern",params:{pattern: "^https?://"},message:"must match pattern \""+"^https?://"+"\""};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(!(formats0.validate(data3))){
const err14 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/format",keyword:"format",params:{format: "uri"},message:"must match format \""+"uri"+"\""};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
}
}
if(data.minimalSubscriptionPlan !== undefined){
let data4 = data.minimalSubscriptionPlan;
if(typeof data4 !== "string"){
const err15 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(!(((((data4 === "FREE") || (data4 === "BASIC")) || (data4 === "STANDARD")) || (data4 === "PRO")) || (data4 === "ENTERPRISE"))){
const err16 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/enum",keyword:"enum",params:{allowedValues: schema58.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
if(data.scopes !== undefined){
let data5 = data.scopes;
if(Array.isArray(data5)){
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(typeof data6 !== "string"){
const err17 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(!((((((((((((((((((((((((((((((data6 === "CLIENT_READ") || (data6 === "CLIENT_WRITE")) || (data6 === "PROJECT_READ")) || (data6 === "PROJECT_WRITE")) || (data6 === "TAG_READ")) || (data6 === "TAG_WRITE")) || (data6 === "TASK_READ")) || (data6 === "TASK_WRITE")) || (data6 === "TIME_ENTRY_READ")) || (data6 === "TIME_ENTRY_WRITE")) || (data6 === "EXPENSE_READ")) || (data6 === "EXPENSE_WRITE")) || (data6 === "INVOICE_READ")) || (data6 === "INVOICE_WRITE")) || (data6 === "USER_READ")) || (data6 === "USER_WRITE")) || (data6 === "GROUP_READ")) || (data6 === "GROUP_WRITE")) || (data6 === "WORKSPACE_READ")) || (data6 === "WORKSPACE_WRITE")) || (data6 === "CUSTOM_FIELDS_READ")) || (data6 === "CUSTOM_FIELDS_WRITE")) || (data6 === "APPROVAL_READ")) || (data6 === "APPROVAL_WRITE")) || (data6 === "SCHEDULING_READ")) || (data6 === "SCHEDULING_WRITE")) || (data6 === "REPORTS_READ")) || (data6 === "REPORTS_WRITE")) || (data6 === "TIME_OFF_READ")) || (data6 === "TIME_OFF_WRITE"))){
const err18 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/enum",keyword:"enum",params:{allowedValues: schema59.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
let i1 = data5.length;
let j0;
if(i1 > 1){
outer0:
for(;i1--;){
for(j0 = i1; j0--;){
if(func0(data5[i1], data5[j0])){
const err19 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/uniqueItems",keyword:"uniqueItems",params:{i: i1, j: j0},message:"must NOT have duplicate items (items ## "+j0+" and "+i1+" are identical)"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
break outer0;
}
}
}
}
}
else {
const err20 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err21 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data.iconPath !== undefined){
if(typeof data.iconPath !== "string"){
const err22 = {instancePath:instancePath+"/iconPath",schemaPath:"#/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data.lifecycle !== undefined){
let data9 = data.lifecycle;
if(Array.isArray(data9)){
const len1 = data9.length;
for(let i2=0; i2<len1; i2++){
let data10 = data9[i2];
if(data10 && typeof data10 == "object" && !Array.isArray(data10)){
if(data10.path === undefined){
const err23 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
if(data10.type === undefined){
const err24 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(data10.path !== undefined){
let data11 = data10.path;
if(typeof data11 === "string"){
if(func2(data11) < 1){
const err25 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
else {
const err26 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data10.type !== undefined){
let data12 = data10.type;
if(typeof data12 !== "string"){
const err27 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(!((((data12 === "INSTALLED") || (data12 === "DELETED")) || (data12 === "SETTINGS_UPDATED")) || (data12 === "STATUS_CHANGED"))){
const err28 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/enum",keyword:"enum",params:{allowedValues: schema60.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
}
else {
const err29 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
let i3 = data9.length;
let j1;
if(i3 > 1){
outer1:
for(;i3--;){
for(j1 = i3; j1--;){
if(func0(data9[i3], data9[j1])){
const err30 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/uniqueItems",keyword:"uniqueItems",params:{i: i3, j: j1},message:"must NOT have duplicate items (items ## "+j1+" and "+i3+" are identical)"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
break outer1;
}
}
}
}
}
else {
const err31 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data.webhooks !== undefined){
let data13 = data.webhooks;
if(Array.isArray(data13)){
const len2 = data13.length;
for(let i4=0; i4<len2; i4++){
let data14 = data13[i4];
if(data14 && typeof data14 == "object" && !Array.isArray(data14)){
if(data14.event === undefined){
const err32 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "event"},message:"must have required property '"+"event"+"'"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
if(data14.path === undefined){
const err33 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
if(data14.event !== undefined){
let data15 = data14.event;
if(typeof data15 !== "string"){
const err34 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
if(!((((((((((((((((((((((((((((((((((((((((((((((((((data15 === "APPROVAL_REQUEST_STATUS_UPDATED") || (data15 === "ASSIGNMENT_CREATED")) || (data15 === "ASSIGNMENT_DELETED")) || (data15 === "ASSIGNMENT_PUBLISHED")) || (data15 === "ASSIGNMENT_UPDATED")) || (data15 === "BALANCE_UPDATED")) || (data15 === "BILLABLE_RATE_UPDATED")) || (data15 === "CLIENT_DELETED")) || (data15 === "CLIENT_UPDATED")) || (data15 === "COST_RATE_UPDATED")) || (data15 === "EXPENSE_CREATED")) || (data15 === "EXPENSE_DELETED")) || (data15 === "EXPENSE_RESTORED")) || (data15 === "EXPENSE_UPDATED")) || (data15 === "INVOICE_UPDATED")) || (data15 === "LIMITED_USERS_ADDED_TO_WORKSPACE")) || (data15 === "NEW_APPROVAL_REQUEST")) || (data15 === "NEW_CLIENT")) || (data15 === "NEW_INVOICE")) || (data15 === "NEW_PROJECT")) || (data15 === "NEW_TAG")) || (data15 === "NEW_TASK")) || (data15 === "NEW_TIME_ENTRY")) || (data15 === "NEW_TIMER_STARTED")) || (data15 === "PROJECT_DELETED")) || (data15 === "PROJECT_UPDATED")) || (data15 === "TAG_DELETED")) || (data15 === "TAG_UPDATED")) || (data15 === "TASK_DELETED")) || (data15 === "TASK_UPDATED")) || (data15 === "TIME_ENTRY_DELETED")) || (data15 === "TIME_ENTRY_RESTORED")) || (data15 === "TIME_ENTRY_SPLIT")) || (data15 === "TIME_ENTRY_UPDATED")) || (data15 === "TIME_OFF_REQUEST_APPROVED")) || (data15 === "TIME_OFF_REQUEST_REJECTED")) || (data15 === "TIME_OFF_REQUEST_UPDATED")) || (data15 === "TIME_OFF_REQUEST_WITHDRAWN")) || (data15 === "TIME_OFF_REQUESTED")) || (data15 === "TIMER_STOPPED")) || (data15 === "USER_ACTIVATED_ON_WORKSPACE")) || (data15 === "USER_DEACTIVATED_ON_WORKSPACE")) || (data15 === "USER_DELETED_FROM_WORKSPACE")) || (data15 === "USER_EMAIL_CHANGED")) || (data15 === "USER_GROUP_CREATED")) || (data15 === "USER_GROUP_DELETED")) || (data15 === "USER_GROUP_UPDATED")) || (data15 === "USER_JOINED_WORKSPACE")) || (data15 === "USER_UPDATED")) || (data15 === "USERS_INVITED_TO_WORKSPACE"))){
const err35 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/enum",keyword:"enum",params:{allowedValues: schema61.properties.event.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
if(data14.path !== undefined){
let data16 = data14.path;
if(typeof data16 === "string"){
if(func2(data16) < 1){
const err36 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
else {
const err37 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
}
let i5 = data13.length;
let j2;
if(i5 > 1){
outer2:
for(;i5--;){
for(j2 = i5; j2--;){
if(func0(data13[i5], data13[j2])){
const err39 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/uniqueItems",keyword:"uniqueItems",params:{i: i5, j: j2},message:"must NOT have duplicate items (items ## "+j2+" and "+i5+" are identical)"};
if(vErrors === null){
vErrors = [err39];
}
else {
vErrors.push(err39);
}
errors++;
break outer2;
}
}
}
}
}
else {
const err40 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err40];
}
else {
vErrors.push(err40);
}
errors++;
}
}
if(data.components !== undefined){
let data17 = data.components;
if(Array.isArray(data17)){
const len3 = data17.length;
for(let i6=0; i6<len3; i6++){
let data18 = data17[i6];
if(data18 && typeof data18 == "object" && !Array.isArray(data18)){
if(data18.type === undefined){
const err41 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err41];
}
else {
vErrors.push(err41);
}
errors++;
}
if(data18.accessLevel === undefined){
const err42 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err42];
}
else {
vErrors.push(err42);
}
errors++;
}
if(data18.path === undefined){
const err43 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err43];
}
else {
vErrors.push(err43);
}
errors++;
}
if(data18.label === undefined){
const err44 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "label"},message:"must have required property '"+"label"+"'"};
if(vErrors === null){
vErrors = [err44];
}
else {
vErrors.push(err44);
}
errors++;
}
if(data18.type !== undefined){
let data19 = data18.type;
if(typeof data19 !== "string"){
const err45 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err45];
}
else {
vErrors.push(err45);
}
errors++;
}
if(!((((((((((data19 === "sidebar") || (data19 === "widget")) || (data19 === "timeoff.tab")) || (data19 === "schedule.tab")) || (data19 === "approvals.tab")) || (data19 === "reports.tab")) || (data19 === "activity.tab")) || (data19 === "team.tab")) || (data19 === "projects.tab")) || (data19 === "invoices.action"))){
const err46 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/enum",keyword:"enum",params:{allowedValues: schema62.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err46];
}
else {
vErrors.push(err46);
}
errors++;
}
}
if(data18.options !== undefined){
let data20 = data18.options;
if(!(data20 && typeof data20 == "object" && !Array.isArray(data20))){
const err47 = {instancePath:instancePath+"/components/" + i6+"/options",schemaPath:"#/definitions/component/properties/options/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err47];
}
else {
vErrors.push(err47);
}
errors++;
}
}
if(data18.label !== undefined){
if(typeof data18.label !== "string"){
const err48 = {instancePath:instancePath+"/components/" + i6+"/label",schemaPath:"#/definitions/component/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err48];
}
else {
vErrors.push(err48);
}
errors++;
}
}
if(data18.accessLevel !== undefined){
let data22 = data18.accessLevel;
if(typeof data22 !== "string"){
const err49 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err49];
}
else {
vErrors.push(err49);
}
errors++;
}
if(!((data22 === "ADMINS") || (data22 === "EVERYONE"))){
const err50 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema62.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err50];
}
else {
vErrors.push(err50);
}
errors++;
}
}
if(data18.path !== undefined){
let data23 = data18.path;
if(typeof data23 === "string"){
if(func2(data23) < 1){
const err51 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err51];
}
else {
vErrors.push(err51);
}
errors++;
}
}
else {
const err52 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err52];
}
else {
vErrors.push(err52);
}
errors++;
}
}
if(data18.iconPath !== undefined){
if(typeof data18.iconPath !== "string"){
const err53 = {instancePath:instancePath+"/components/" + i6+"/iconPath",schemaPath:"#/definitions/component/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err53];
}
else {
vErrors.push(err53);
}
errors++;
}
}
if(data18.width !== undefined){
let data25 = data18.width;
if(!((typeof data25 == "number") && (!(data25 % 1) && !isNaN(data25)))){
const err54 = {instancePath:instancePath+"/components/" + i6+"/width",schemaPath:"#/definitions/component/properties/width/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err54];
}
else {
vErrors.push(err54);
}
errors++;
}
}
if(data18.height !== undefined){
let data26 = data18.height;
if(!((typeof data26 == "number") && (!(data26 % 1) && !isNaN(data26)))){
const err55 = {instancePath:instancePath+"/components/" + i6+"/height",schemaPath:"#/definitions/component/properties/height/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err55];
}
else {
vErrors.push(err55);
}
errors++;
}
}
}
else {
const err56 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err56];
}
else {
vErrors.push(err56);
}
errors++;
}
}
let i7 = data17.length;
let j3;
if(i7 > 1){
outer3:
for(;i7--;){
for(j3 = i7; j3--;){
if(func0(data17[i7], data17[j3])){
const err57 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/uniqueItems",keyword:"uniqueItems",params:{i: i7, j: j3},message:"must NOT have duplicate items (items ## "+j3+" and "+i7+" are identical)"};
if(vErrors === null){
vErrors = [err57];
}
else {
vErrors.push(err57);
}
errors++;
break outer3;
}
}
}
}
}
else {
const err58 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err58];
}
else {
vErrors.push(err58);
}
errors++;
}
}
if(data.settings !== undefined){
let data27 = data.settings;
const _errs61 = errors;
let valid22 = false;
const _errs62 = errors;
if(typeof data27 === "string"){
if(func2(data27) < 1){
const err59 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err59];
}
else {
vErrors.push(err59);
}
errors++;
}
}
else {
const err60 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err60];
}
else {
vErrors.push(err60);
}
errors++;
}
var _valid0 = _errs62 === errors;
valid22 = valid22 || _valid0;
if(!valid22){
const _errs65 = errors;
if(!(validate32(data27, {instancePath:instancePath+"/settings",parentData:data,parentDataProperty:"settings",rootData}))){
vErrors = vErrors === null ? validate32.errors : vErrors.concat(validate32.errors);
errors = vErrors.length;
}
var _valid0 = _errs65 === errors;
valid22 = valid22 || _valid0;
}
if(!valid22){
const err61 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/anyOf",keyword:"anyOf",params:{},message:"must match a schema in anyOf"};
if(vErrors === null){
vErrors = [err61];
}
else {
vErrors.push(err61);
}
errors++;
}
else {
errors = _errs61;
if(vErrors !== null){
if(_errs61){
vErrors.length = _errs61;
}
else {
vErrors = null;
}
}
}
}
}
else {
const err62 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err62];
}
else {
vErrors.push(err62);
}
errors++;
}
validate31.errors = vErrors;
return errors === 0;
}

export const validateManifest1_5_1 = validate38;
const schema71 = {"$schema":"http://json-schema.org/draft-04/schema#","type":"object","version":"1.5.1","definitions":{"url":{"format":"uri","pattern":"^https?://"},"webhook":{"type":"object","properties":{"event":{"type":"string","enum":["APPROVAL_REQUEST_STATUS_UPDATED","ASSIGNMENT_CREATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED","ASSIGNMENT_UPDATED","BALANCE_UPDATED","BILLABLE_RATE_UPDATED","CLIENT_DELETED","CLIENT_UPDATED","COST_RATE_UPDATED","EXPENSE_CREATED","EXPENSE_DELETED","EXPENSE_RESTORED","EXPENSE_UPDATED","INVOICE_UPDATED","LIMITED_USERS_ADDED_TO_WORKSPACE","NEW_APPROVAL_REQUEST","NEW_CLIENT","NEW_INVOICE","NEW_PROJECT","NEW_TAG","NEW_TASK","NEW_TIME_ENTRY","NEW_TIMER_STARTED","PROJECT_DELETED","PROJECT_UPDATED","TAG_DELETED","TAG_UPDATED","TASK_DELETED","TASK_UPDATED","TIME_ENTRY_DELETED","TIME_ENTRY_RESTORED","TIME_ENTRY_SPLIT","TIME_ENTRY_UPDATED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_STARTED","TIME_OFF_REQUEST_UPDATED","TIME_OFF_REQUEST_WITHDRAWN","TIME_OFF_REQUESTED","TIMER_STOPPED","USER_ACTIVATED_ON_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_EMAIL_CHANGED","USER_GROUP_CREATED","USER_GROUP_DELETED","USER_GROUP_UPDATED","USER_JOINED_WORKSPACE","USER_UPDATED","USERS_INVITED_TO_WORKSPACE"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]},"lifecycle":{"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]},"scope":{"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]},"component":{"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab","invoices.action"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]},"setting":{"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]},"settingsHeader":{"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]},"settingsGroup":{"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]},"settingsTab":{"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]},"settings":{"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]},"selfHostedSettings":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."},"minimalSubscriptionPlan":{"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]}},"properties":{"schemaVersion":{"description":"All JSON schemes will be versioned and this field specifies which version will be used to validate JSON manifest. If no 'schemaVersion' is defined, latest JSON schema version will be used.","type":["string","integer"],"minLength":1,"minimum":1},"key":{"type":"string","minLength":2,"maxLength":50,"description":"Serves as addon identifier. All addons must have unique key."},"name":{"type":"string","minLength":1,"maxLength":50,"description":"Addon name"},"baseUrl":{"$ref":"#/definitions/url","description":"Base url on which addon app is hosted. This url with 'path' from the following entities is used when constructing urls for webhooks, components, lifecycle hooks, etc.","example":["https://addon-address.example.com/"]},"minimalSubscriptionPlan":{"$ref":"#/definitions/minimalSubscriptionPlan","description":"Minimal Clockify's subscription plan that is required for addon. This plan is used when checking if user's current plan is at least equal to the plan required by addon.","example":["PRO"]},"scopes":{"type":"array","uniqueItems":true,"description":"API scopes that addon is using.","items":{"$ref":"#/definitions/scope","example":["PROJECT_READ"]}},"description":{"type":"string","description":"Brief description of given addon functionalities and purpose."},"iconPath":{"type":"string","description":"Path to addon icon. Path is part of the url where image icon is being hosted. Full url is constructed by concatenating addon 'baseUrl' and path."},"lifecycle":{"type":"array","uniqueItems":true,"description":"List of defined lifecycle hooks for given addon.","items":{"$ref":"#/definitions/lifecycle"}},"webhooks":{"type":"array","uniqueItems":true,"description":"List of defined webhooks for given addon.","items":{"$ref":"#/definitions/webhook"}},"components":{"type":"array","description":"List of defined components for given addon.","uniqueItems":true,"items":{"$ref":"#/definitions/component"}},"settings":{"anyOf":[{"$ref":"#/definitions/selfHostedSettings"},{"$ref":"#/definitions/settings"}]}},"required":["key","name","baseUrl","minimalSubscriptionPlan"]};
const schema72 = {"format":"uri","pattern":"^https?://"};
const schema73 = {"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]};
const schema74 = {"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]};
const schema75 = {"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]};
const schema76 = {"type":"object","properties":{"event":{"type":"string","enum":["APPROVAL_REQUEST_STATUS_UPDATED","ASSIGNMENT_CREATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED","ASSIGNMENT_UPDATED","BALANCE_UPDATED","BILLABLE_RATE_UPDATED","CLIENT_DELETED","CLIENT_UPDATED","COST_RATE_UPDATED","EXPENSE_CREATED","EXPENSE_DELETED","EXPENSE_RESTORED","EXPENSE_UPDATED","INVOICE_UPDATED","LIMITED_USERS_ADDED_TO_WORKSPACE","NEW_APPROVAL_REQUEST","NEW_CLIENT","NEW_INVOICE","NEW_PROJECT","NEW_TAG","NEW_TASK","NEW_TIME_ENTRY","NEW_TIMER_STARTED","PROJECT_DELETED","PROJECT_UPDATED","TAG_DELETED","TAG_UPDATED","TASK_DELETED","TASK_UPDATED","TIME_ENTRY_DELETED","TIME_ENTRY_RESTORED","TIME_ENTRY_SPLIT","TIME_ENTRY_UPDATED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_STARTED","TIME_OFF_REQUEST_UPDATED","TIME_OFF_REQUEST_WITHDRAWN","TIME_OFF_REQUESTED","TIMER_STOPPED","USER_ACTIVATED_ON_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_EMAIL_CHANGED","USER_GROUP_CREATED","USER_GROUP_DELETED","USER_GROUP_UPDATED","USER_JOINED_WORKSPACE","USER_UPDATED","USERS_INVITED_TO_WORKSPACE"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]};
const schema77 = {"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab","invoices.action"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]};
const schema78 = {"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."};
const schema79 = {"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]};
const schema80 = {"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]};
const schema81 = {"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]};
const schema84 = {"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]};
const schema82 = {"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]};

function validate41(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.title === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.settings === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "settings"},message:"must have required property '"+"settings"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
else {
const err4 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
if(data.title !== undefined){
let data1 = data.title;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err5 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
else {
const err6 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err7 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
if(data.header !== undefined){
let data3 = data.header;
if(data3 && typeof data3 == "object" && !Array.isArray(data3)){
if(data3.title === undefined){
const err8 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
if(data3.title !== undefined){
let data4 = data3.title;
if(typeof data4 === "string"){
if(func2(data4) < 1){
const err9 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
else {
const err10 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
}
else {
const err11 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
if(data.settings !== undefined){
let data5 = data.settings;
if(Array.isArray(data5)){
if(data5.length < 1){
const err12 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(data6 && typeof data6 == "object" && !Array.isArray(data6)){
if(data6.id === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data6.name === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data6.accessLevel === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data6.type === undefined){
const err16 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
if(data6.value === undefined){
const err17 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(data6.id !== undefined){
let data7 = data6.id;
if(typeof data7 === "string"){
if(func2(data7) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data6.name !== undefined){
let data8 = data6.name;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err20 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
else {
const err21 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data6.description !== undefined){
if(typeof data6.description !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i0+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data6.placeholder !== undefined){
if(typeof data6.placeholder !== "string"){
const err23 = {instancePath:instancePath+"/settings/" + i0+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data6.accessLevel !== undefined){
let data11 = data6.accessLevel;
if(typeof data11 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((data11 === "ADMINS") || (data11 === "EVERYONE"))){
const err25 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema84.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data6.type !== undefined){
let data12 = data6.type;
if(typeof data12 !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
if(!((((((((data12 === "TXT") || (data12 === "NUMBER")) || (data12 === "DROPDOWN_SINGLE")) || (data12 === "DROPDOWN_MULTIPLE")) || (data12 === "CHECKBOX")) || (data12 === "LINK")) || (data12 === "USER_DROPDOWN_SINGLE")) || (data12 === "USER_DROPDOWN_MULTIPLE"))){
const err27 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema84.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
}
if(data6.key !== undefined){
if(typeof data6.key !== "string"){
const err28 = {instancePath:instancePath+"/settings/" + i0+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(data6.value !== undefined){
let data14 = data6.value;
if((((typeof data14 !== "string") && (!(typeof data14 == "number"))) && (!(Array.isArray(data14)))) && (typeof data14 !== "boolean")){
const err29 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema84.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
if(typeof data14 === "string"){
if(func2(data14) < 1){
const err30 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(Array.isArray(data14)){
if(data14.length < 1){
const err31 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
}
if(data6.allowedValues !== undefined){
if(!(Array.isArray(data6.allowedValues))){
const err32 = {instancePath:instancePath+"/settings/" + i0+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data6.required !== undefined){
if(typeof data6.required !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i0+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
if(data6.copyable !== undefined){
if(typeof data6.copyable !== "boolean"){
const err34 = {instancePath:instancePath+"/settings/" + i0+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
if(data6.readOnly !== undefined){
if(typeof data6.readOnly !== "boolean"){
const err35 = {instancePath:instancePath+"/settings/" + i0+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
}
else {
const err37 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
validate41.errors = vErrors;
return errors === 0;
}


function validate40(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err2 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
else {
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
if(data.name !== undefined){
let data1 = data.name;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err4 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
else {
const err5 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(data.header !== undefined){
let data2 = data.header;
if(data2 && typeof data2 == "object" && !Array.isArray(data2)){
if(data2.title === undefined){
const err6 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
if(data2.title !== undefined){
let data3 = data2.title;
if(typeof data3 === "string"){
if(func2(data3) < 1){
const err7 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
else {
const err8 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
}
else {
const err9 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.groups !== undefined){
let data4 = data.groups;
if(Array.isArray(data4)){
const len0 = data4.length;
for(let i0=0; i0<len0; i0++){
if(!(validate41(data4[i0], {instancePath:instancePath+"/groups/" + i0,parentData:data4,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate41.errors : vErrors.concat(validate41.errors);
errors = vErrors.length;
}
}
}
else {
const err10 = {instancePath:instancePath+"/groups",schemaPath:"#/properties/groups/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
if(data.settings !== undefined){
let data6 = data.settings;
if(Array.isArray(data6)){
const len1 = data6.length;
for(let i1=0; i1<len1; i1++){
let data7 = data6[i1];
if(data7 && typeof data7 == "object" && !Array.isArray(data7)){
if(data7.id === undefined){
const err11 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
if(data7.name === undefined){
const err12 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
if(data7.accessLevel === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data7.type === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data7.value === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data7.id !== undefined){
let data8 = data7.id;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err16 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
else {
const err17 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
}
if(data7.name !== undefined){
let data9 = data7.name;
if(typeof data9 === "string"){
if(func2(data9) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data7.description !== undefined){
if(typeof data7.description !== "string"){
const err20 = {instancePath:instancePath+"/settings/" + i1+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data7.placeholder !== undefined){
if(typeof data7.placeholder !== "string"){
const err21 = {instancePath:instancePath+"/settings/" + i1+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data7.accessLevel !== undefined){
let data12 = data7.accessLevel;
if(typeof data12 !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
if(!((data12 === "ADMINS") || (data12 === "EVERYONE"))){
const err23 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema84.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data7.type !== undefined){
let data13 = data7.type;
if(typeof data13 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((((((((data13 === "TXT") || (data13 === "NUMBER")) || (data13 === "DROPDOWN_SINGLE")) || (data13 === "DROPDOWN_MULTIPLE")) || (data13 === "CHECKBOX")) || (data13 === "LINK")) || (data13 === "USER_DROPDOWN_SINGLE")) || (data13 === "USER_DROPDOWN_MULTIPLE"))){
const err25 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema84.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data7.key !== undefined){
if(typeof data7.key !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i1+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data7.value !== undefined){
let data15 = data7.value;
if((((typeof data15 !== "string") && (!(typeof data15 == "number"))) && (!(Array.isArray(data15)))) && (typeof data15 !== "boolean")){
const err27 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema84.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(typeof data15 === "string"){
if(func2(data15) < 1){
const err28 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(Array.isArray(data15)){
if(data15.length < 1){
const err29 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
}
if(data7.allowedValues !== undefined){
if(!(Array.isArray(data7.allowedValues))){
const err30 = {instancePath:instancePath+"/settings/" + i1+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(data7.required !== undefined){
if(typeof data7.required !== "boolean"){
const err31 = {instancePath:instancePath+"/settings/" + i1+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data7.copyable !== undefined){
if(typeof data7.copyable !== "boolean"){
const err32 = {instancePath:instancePath+"/settings/" + i1+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data7.readOnly !== undefined){
if(typeof data7.readOnly !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i1+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
}
else {
const err34 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
}
else {
const err35 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
validate40.errors = vErrors;
return errors === 0;
}


function validate39(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.tabs === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "tabs"},message:"must have required property '"+"tabs"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.tabs !== undefined){
let data0 = data.tabs;
if(Array.isArray(data0)){
if(data0.length < 1){
const err1 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
const len0 = data0.length;
for(let i0=0; i0<len0; i0++){
if(!(validate40(data0[i0], {instancePath:instancePath+"/tabs/" + i0,parentData:data0,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate40.errors : vErrors.concat(validate40.errors);
errors = vErrors.length;
}
}
}
else {
const err2 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
}
else {
const err3 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
validate39.errors = vErrors;
return errors === 0;
}


function validate38(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.key === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "key"},message:"must have required property '"+"key"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.baseUrl === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "baseUrl"},message:"must have required property '"+"baseUrl"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.minimalSubscriptionPlan === undefined){
const err3 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "minimalSubscriptionPlan"},message:"must have required property '"+"minimalSubscriptionPlan"+"'"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
if(data.schemaVersion !== undefined){
let data0 = data.schemaVersion;
if((typeof data0 !== "string") && (!((typeof data0 == "number") && (!(data0 % 1) && !isNaN(data0))))){
const err4 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/type",keyword:"type",params:{type: schema71.properties.schemaVersion.type},message:"must be string,integer"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
if(typeof data0 == "number"){
if(data0 < 1 || isNaN(data0)){
const err5 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minimum",keyword:"minimum",params:{comparison: ">=", limit: 1},message:"must be >= 1"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err6 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
}
if(data.key !== undefined){
let data1 = data.key;
if(typeof data1 === "string"){
if(func2(data1) > 50){
const err7 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
if(func2(data1) < 2){
const err8 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/minLength",keyword:"minLength",params:{limit: 2},message:"must NOT have fewer than 2 characters"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
else {
const err9 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.name !== undefined){
let data2 = data.name;
if(typeof data2 === "string"){
if(func2(data2) > 50){
const err10 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
if(func2(data2) < 1){
const err11 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
else {
const err12 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
}
if(data.baseUrl !== undefined){
let data3 = data.baseUrl;
if(typeof data3 === "string"){
if(!pattern0.test(data3)){
const err13 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/pattern",keyword:"pattern",params:{pattern: "^https?://"},message:"must match pattern \""+"^https?://"+"\""};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(!(formats0.validate(data3))){
const err14 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/format",keyword:"format",params:{format: "uri"},message:"must match format \""+"uri"+"\""};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
}
}
if(data.minimalSubscriptionPlan !== undefined){
let data4 = data.minimalSubscriptionPlan;
if(typeof data4 !== "string"){
const err15 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(!(((((data4 === "FREE") || (data4 === "BASIC")) || (data4 === "STANDARD")) || (data4 === "PRO")) || (data4 === "ENTERPRISE"))){
const err16 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/enum",keyword:"enum",params:{allowedValues: schema73.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
if(data.scopes !== undefined){
let data5 = data.scopes;
if(Array.isArray(data5)){
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(typeof data6 !== "string"){
const err17 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(!((((((((((((((((((((((((((((((data6 === "CLIENT_READ") || (data6 === "CLIENT_WRITE")) || (data6 === "PROJECT_READ")) || (data6 === "PROJECT_WRITE")) || (data6 === "TAG_READ")) || (data6 === "TAG_WRITE")) || (data6 === "TASK_READ")) || (data6 === "TASK_WRITE")) || (data6 === "TIME_ENTRY_READ")) || (data6 === "TIME_ENTRY_WRITE")) || (data6 === "EXPENSE_READ")) || (data6 === "EXPENSE_WRITE")) || (data6 === "INVOICE_READ")) || (data6 === "INVOICE_WRITE")) || (data6 === "USER_READ")) || (data6 === "USER_WRITE")) || (data6 === "GROUP_READ")) || (data6 === "GROUP_WRITE")) || (data6 === "WORKSPACE_READ")) || (data6 === "WORKSPACE_WRITE")) || (data6 === "CUSTOM_FIELDS_READ")) || (data6 === "CUSTOM_FIELDS_WRITE")) || (data6 === "APPROVAL_READ")) || (data6 === "APPROVAL_WRITE")) || (data6 === "SCHEDULING_READ")) || (data6 === "SCHEDULING_WRITE")) || (data6 === "REPORTS_READ")) || (data6 === "REPORTS_WRITE")) || (data6 === "TIME_OFF_READ")) || (data6 === "TIME_OFF_WRITE"))){
const err18 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/enum",keyword:"enum",params:{allowedValues: schema74.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
let i1 = data5.length;
let j0;
if(i1 > 1){
outer0:
for(;i1--;){
for(j0 = i1; j0--;){
if(func0(data5[i1], data5[j0])){
const err19 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/uniqueItems",keyword:"uniqueItems",params:{i: i1, j: j0},message:"must NOT have duplicate items (items ## "+j0+" and "+i1+" are identical)"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
break outer0;
}
}
}
}
}
else {
const err20 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err21 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data.iconPath !== undefined){
if(typeof data.iconPath !== "string"){
const err22 = {instancePath:instancePath+"/iconPath",schemaPath:"#/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data.lifecycle !== undefined){
let data9 = data.lifecycle;
if(Array.isArray(data9)){
const len1 = data9.length;
for(let i2=0; i2<len1; i2++){
let data10 = data9[i2];
if(data10 && typeof data10 == "object" && !Array.isArray(data10)){
if(data10.path === undefined){
const err23 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
if(data10.type === undefined){
const err24 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(data10.path !== undefined){
let data11 = data10.path;
if(typeof data11 === "string"){
if(func2(data11) < 1){
const err25 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
else {
const err26 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data10.type !== undefined){
let data12 = data10.type;
if(typeof data12 !== "string"){
const err27 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(!((((data12 === "INSTALLED") || (data12 === "DELETED")) || (data12 === "SETTINGS_UPDATED")) || (data12 === "STATUS_CHANGED"))){
const err28 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/enum",keyword:"enum",params:{allowedValues: schema75.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
}
else {
const err29 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
let i3 = data9.length;
let j1;
if(i3 > 1){
outer1:
for(;i3--;){
for(j1 = i3; j1--;){
if(func0(data9[i3], data9[j1])){
const err30 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/uniqueItems",keyword:"uniqueItems",params:{i: i3, j: j1},message:"must NOT have duplicate items (items ## "+j1+" and "+i3+" are identical)"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
break outer1;
}
}
}
}
}
else {
const err31 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data.webhooks !== undefined){
let data13 = data.webhooks;
if(Array.isArray(data13)){
const len2 = data13.length;
for(let i4=0; i4<len2; i4++){
let data14 = data13[i4];
if(data14 && typeof data14 == "object" && !Array.isArray(data14)){
if(data14.event === undefined){
const err32 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "event"},message:"must have required property '"+"event"+"'"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
if(data14.path === undefined){
const err33 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
if(data14.event !== undefined){
let data15 = data14.event;
if(typeof data15 !== "string"){
const err34 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
if(!(((((((((((((((((((((((((((((((((((((((((((((((((((data15 === "APPROVAL_REQUEST_STATUS_UPDATED") || (data15 === "ASSIGNMENT_CREATED")) || (data15 === "ASSIGNMENT_DELETED")) || (data15 === "ASSIGNMENT_PUBLISHED")) || (data15 === "ASSIGNMENT_UPDATED")) || (data15 === "BALANCE_UPDATED")) || (data15 === "BILLABLE_RATE_UPDATED")) || (data15 === "CLIENT_DELETED")) || (data15 === "CLIENT_UPDATED")) || (data15 === "COST_RATE_UPDATED")) || (data15 === "EXPENSE_CREATED")) || (data15 === "EXPENSE_DELETED")) || (data15 === "EXPENSE_RESTORED")) || (data15 === "EXPENSE_UPDATED")) || (data15 === "INVOICE_UPDATED")) || (data15 === "LIMITED_USERS_ADDED_TO_WORKSPACE")) || (data15 === "NEW_APPROVAL_REQUEST")) || (data15 === "NEW_CLIENT")) || (data15 === "NEW_INVOICE")) || (data15 === "NEW_PROJECT")) || (data15 === "NEW_TAG")) || (data15 === "NEW_TASK")) || (data15 === "NEW_TIME_ENTRY")) || (data15 === "NEW_TIMER_STARTED")) || (data15 === "PROJECT_DELETED")) || (data15 === "PROJECT_UPDATED")) || (data15 === "TAG_DELETED")) || (data15 === "TAG_UPDATED")) || (data15 === "TASK_DELETED")) || (data15 === "TASK_UPDATED")) || (data15 === "TIME_ENTRY_DELETED")) || (data15 === "TIME_ENTRY_RESTORED")) || (data15 === "TIME_ENTRY_SPLIT")) || (data15 === "TIME_ENTRY_UPDATED")) || (data15 === "TIME_OFF_REQUEST_APPROVED")) || (data15 === "TIME_OFF_REQUEST_REJECTED")) || (data15 === "TIME_OFF_REQUEST_STARTED")) || (data15 === "TIME_OFF_REQUEST_UPDATED")) || (data15 === "TIME_OFF_REQUEST_WITHDRAWN")) || (data15 === "TIME_OFF_REQUESTED")) || (data15 === "TIMER_STOPPED")) || (data15 === "USER_ACTIVATED_ON_WORKSPACE")) || (data15 === "USER_DEACTIVATED_ON_WORKSPACE")) || (data15 === "USER_DELETED_FROM_WORKSPACE")) || (data15 === "USER_EMAIL_CHANGED")) || (data15 === "USER_GROUP_CREATED")) || (data15 === "USER_GROUP_DELETED")) || (data15 === "USER_GROUP_UPDATED")) || (data15 === "USER_JOINED_WORKSPACE")) || (data15 === "USER_UPDATED")) || (data15 === "USERS_INVITED_TO_WORKSPACE"))){
const err35 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/enum",keyword:"enum",params:{allowedValues: schema76.properties.event.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
if(data14.path !== undefined){
let data16 = data14.path;
if(typeof data16 === "string"){
if(func2(data16) < 1){
const err36 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
else {
const err37 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
}
let i5 = data13.length;
let j2;
if(i5 > 1){
outer2:
for(;i5--;){
for(j2 = i5; j2--;){
if(func0(data13[i5], data13[j2])){
const err39 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/uniqueItems",keyword:"uniqueItems",params:{i: i5, j: j2},message:"must NOT have duplicate items (items ## "+j2+" and "+i5+" are identical)"};
if(vErrors === null){
vErrors = [err39];
}
else {
vErrors.push(err39);
}
errors++;
break outer2;
}
}
}
}
}
else {
const err40 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err40];
}
else {
vErrors.push(err40);
}
errors++;
}
}
if(data.components !== undefined){
let data17 = data.components;
if(Array.isArray(data17)){
const len3 = data17.length;
for(let i6=0; i6<len3; i6++){
let data18 = data17[i6];
if(data18 && typeof data18 == "object" && !Array.isArray(data18)){
if(data18.type === undefined){
const err41 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err41];
}
else {
vErrors.push(err41);
}
errors++;
}
if(data18.accessLevel === undefined){
const err42 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err42];
}
else {
vErrors.push(err42);
}
errors++;
}
if(data18.path === undefined){
const err43 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err43];
}
else {
vErrors.push(err43);
}
errors++;
}
if(data18.label === undefined){
const err44 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "label"},message:"must have required property '"+"label"+"'"};
if(vErrors === null){
vErrors = [err44];
}
else {
vErrors.push(err44);
}
errors++;
}
if(data18.type !== undefined){
let data19 = data18.type;
if(typeof data19 !== "string"){
const err45 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err45];
}
else {
vErrors.push(err45);
}
errors++;
}
if(!((((((((((data19 === "sidebar") || (data19 === "widget")) || (data19 === "timeoff.tab")) || (data19 === "schedule.tab")) || (data19 === "approvals.tab")) || (data19 === "reports.tab")) || (data19 === "activity.tab")) || (data19 === "team.tab")) || (data19 === "projects.tab")) || (data19 === "invoices.action"))){
const err46 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/enum",keyword:"enum",params:{allowedValues: schema77.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err46];
}
else {
vErrors.push(err46);
}
errors++;
}
}
if(data18.options !== undefined){
let data20 = data18.options;
if(!(data20 && typeof data20 == "object" && !Array.isArray(data20))){
const err47 = {instancePath:instancePath+"/components/" + i6+"/options",schemaPath:"#/definitions/component/properties/options/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err47];
}
else {
vErrors.push(err47);
}
errors++;
}
}
if(data18.label !== undefined){
if(typeof data18.label !== "string"){
const err48 = {instancePath:instancePath+"/components/" + i6+"/label",schemaPath:"#/definitions/component/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err48];
}
else {
vErrors.push(err48);
}
errors++;
}
}
if(data18.accessLevel !== undefined){
let data22 = data18.accessLevel;
if(typeof data22 !== "string"){
const err49 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err49];
}
else {
vErrors.push(err49);
}
errors++;
}
if(!((data22 === "ADMINS") || (data22 === "EVERYONE"))){
const err50 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema77.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err50];
}
else {
vErrors.push(err50);
}
errors++;
}
}
if(data18.path !== undefined){
let data23 = data18.path;
if(typeof data23 === "string"){
if(func2(data23) < 1){
const err51 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err51];
}
else {
vErrors.push(err51);
}
errors++;
}
}
else {
const err52 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err52];
}
else {
vErrors.push(err52);
}
errors++;
}
}
if(data18.iconPath !== undefined){
if(typeof data18.iconPath !== "string"){
const err53 = {instancePath:instancePath+"/components/" + i6+"/iconPath",schemaPath:"#/definitions/component/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err53];
}
else {
vErrors.push(err53);
}
errors++;
}
}
if(data18.width !== undefined){
let data25 = data18.width;
if(!((typeof data25 == "number") && (!(data25 % 1) && !isNaN(data25)))){
const err54 = {instancePath:instancePath+"/components/" + i6+"/width",schemaPath:"#/definitions/component/properties/width/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err54];
}
else {
vErrors.push(err54);
}
errors++;
}
}
if(data18.height !== undefined){
let data26 = data18.height;
if(!((typeof data26 == "number") && (!(data26 % 1) && !isNaN(data26)))){
const err55 = {instancePath:instancePath+"/components/" + i6+"/height",schemaPath:"#/definitions/component/properties/height/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err55];
}
else {
vErrors.push(err55);
}
errors++;
}
}
}
else {
const err56 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err56];
}
else {
vErrors.push(err56);
}
errors++;
}
}
let i7 = data17.length;
let j3;
if(i7 > 1){
outer3:
for(;i7--;){
for(j3 = i7; j3--;){
if(func0(data17[i7], data17[j3])){
const err57 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/uniqueItems",keyword:"uniqueItems",params:{i: i7, j: j3},message:"must NOT have duplicate items (items ## "+j3+" and "+i7+" are identical)"};
if(vErrors === null){
vErrors = [err57];
}
else {
vErrors.push(err57);
}
errors++;
break outer3;
}
}
}
}
}
else {
const err58 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err58];
}
else {
vErrors.push(err58);
}
errors++;
}
}
if(data.settings !== undefined){
let data27 = data.settings;
const _errs61 = errors;
let valid22 = false;
const _errs62 = errors;
if(typeof data27 === "string"){
if(func2(data27) < 1){
const err59 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err59];
}
else {
vErrors.push(err59);
}
errors++;
}
}
else {
const err60 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err60];
}
else {
vErrors.push(err60);
}
errors++;
}
var _valid0 = _errs62 === errors;
valid22 = valid22 || _valid0;
if(!valid22){
const _errs65 = errors;
if(!(validate39(data27, {instancePath:instancePath+"/settings",parentData:data,parentDataProperty:"settings",rootData}))){
vErrors = vErrors === null ? validate39.errors : vErrors.concat(validate39.errors);
errors = vErrors.length;
}
var _valid0 = _errs65 === errors;
valid22 = valid22 || _valid0;
}
if(!valid22){
const err61 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/anyOf",keyword:"anyOf",params:{},message:"must match a schema in anyOf"};
if(vErrors === null){
vErrors = [err61];
}
else {
vErrors.push(err61);
}
errors++;
}
else {
errors = _errs61;
if(vErrors !== null){
if(_errs61){
vErrors.length = _errs61;
}
else {
vErrors = null;
}
}
}
}
}
else {
const err62 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err62];
}
else {
vErrors.push(err62);
}
errors++;
}
validate38.errors = vErrors;
return errors === 0;
}

export const validateManifest1_6 = validate45;
const schema86 = {"$schema":"http://json-schema.org/draft-04/schema#","type":"object","version":"1.6","definitions":{"url":{"format":"uri","pattern":"^https?://"},"webhook":{"type":"object","properties":{"event":{"type":"string","enum":["APPROVAL_REQUEST_STATUS_UPDATED","ASSIGNMENT_CREATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED","ASSIGNMENT_UPDATED","BALANCE_UPDATED","BILLABLE_RATE_UPDATED","CLIENT_DELETED","CLIENT_UPDATED","COST_RATE_UPDATED","EXPENSE_CREATED","EXPENSE_DELETED","EXPENSE_RESTORED","EXPENSE_UPDATED","INVOICE_UPDATED","LIMITED_USERS_ADDED_TO_WORKSPACE","NEW_APPROVAL_REQUEST","NEW_CLIENT","NEW_INVOICE","NEW_PROJECT","NEW_TAG","NEW_TASK","NEW_TIME_ENTRY","NEW_TIMER_STARTED","PROJECT_DELETED","PROJECT_UPDATED","TAG_DELETED","TAG_UPDATED","TASK_DELETED","TASK_UPDATED","TIME_ENTRY_DELETED","TIME_ENTRY_RESTORED","TIME_ENTRY_SPLIT","TIME_ENTRY_UPDATED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_STARTED","TIME_OFF_REQUEST_UPDATED","TIME_OFF_REQUEST_WITHDRAWN","TIME_OFF_REQUESTED","TIMER_STOPPED","USER_ACTIVATED_ON_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_EMAIL_CHANGED","USER_GROUP_CREATED","USER_GROUP_DELETED","USER_GROUP_UPDATED","USER_JOINED_WORKSPACE","USER_UPDATED","USERS_INVITED_TO_WORKSPACE"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]},"lifecycle":{"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]},"scope":{"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]},"component":{"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab","invoices.action","timeentries.action.uiblocks"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]},"setting":{"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]},"settingsHeader":{"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]},"settingsGroup":{"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]},"settingsTab":{"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]},"settings":{"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]},"selfHostedSettings":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."},"minimalSubscriptionPlan":{"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]}},"properties":{"schemaVersion":{"description":"All JSON schemes will be versioned and this field specifies which version will be used to validate JSON manifest. If no 'schemaVersion' is defined, latest JSON schema version will be used.","type":["string","integer"],"minLength":1,"minimum":1},"key":{"type":"string","minLength":2,"maxLength":50,"description":"Serves as addon identifier. All addons must have unique key."},"name":{"type":"string","minLength":1,"maxLength":50,"description":"Addon name"},"baseUrl":{"$ref":"#/definitions/url","description":"Base url on which addon app is hosted. This url with 'path' from the following entities is used when constructing urls for webhooks, components, lifecycle hooks, etc.","example":["https://addon-address.example.com/"]},"minimalSubscriptionPlan":{"$ref":"#/definitions/minimalSubscriptionPlan","description":"Minimal Clockify's subscription plan that is required for addon. This plan is used when checking if user's current plan is at least equal to the plan required by addon.","example":["PRO"]},"scopes":{"type":"array","uniqueItems":true,"description":"API scopes that addon is using.","items":{"$ref":"#/definitions/scope","example":["PROJECT_READ"]}},"description":{"type":"string","description":"Brief description of given addon functionalities and purpose."},"iconPath":{"type":"string","description":"Path to addon icon. Path is part of the url where image icon is being hosted. Full url is constructed by concatenating addon 'baseUrl' and path."},"lifecycle":{"type":"array","uniqueItems":true,"description":"List of defined lifecycle hooks for given addon.","items":{"$ref":"#/definitions/lifecycle"}},"webhooks":{"type":"array","uniqueItems":true,"description":"List of defined webhooks for given addon.","items":{"$ref":"#/definitions/webhook"}},"components":{"type":"array","description":"List of defined components for given addon.","uniqueItems":true,"items":{"$ref":"#/definitions/component"}},"settings":{"anyOf":[{"$ref":"#/definitions/selfHostedSettings"},{"$ref":"#/definitions/settings"}]}},"required":["key","name","baseUrl","minimalSubscriptionPlan"]};
const schema87 = {"format":"uri","pattern":"^https?://"};
const schema88 = {"type":"string","description":"Specifies Clockify's minimal subscription plan required by addon.","enum":["FREE","BASIC","STANDARD","PRO","ENTERPRISE"]};
const schema89 = {"description":"Api scope used by addon.","type":"string","enum":["CLIENT_READ","CLIENT_WRITE","PROJECT_READ","PROJECT_WRITE","TAG_READ","TAG_WRITE","TASK_READ","TASK_WRITE","TIME_ENTRY_READ","TIME_ENTRY_WRITE","EXPENSE_READ","EXPENSE_WRITE","INVOICE_READ","INVOICE_WRITE","USER_READ","USER_WRITE","GROUP_READ","GROUP_WRITE","WORKSPACE_READ","WORKSPACE_WRITE","CUSTOM_FIELDS_READ","CUSTOM_FIELDS_WRITE","APPROVAL_READ","APPROVAL_WRITE","SCHEDULING_READ","SCHEDULING_WRITE","REPORTS_READ","REPORTS_WRITE","TIME_OFF_READ","TIME_OFF_WRITE"]};
const schema90 = {"description":"Specialized webhook triggered on addon lifecycle event.","type":"object","properties":{"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving lifecycle hooks from Clockify side. Path is just part of url to which a lifecycle hook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path."},"type":{"type":"string","description":"Specifies addon lifecycle event you want to be notified by Clockify.","enum":["INSTALLED","DELETED","SETTINGS_UPDATED","STATUS_CHANGED"]}},"required":["path","type"]};
const schema91 = {"type":"object","properties":{"event":{"type":"string","enum":["APPROVAL_REQUEST_STATUS_UPDATED","ASSIGNMENT_CREATED","ASSIGNMENT_DELETED","ASSIGNMENT_PUBLISHED","ASSIGNMENT_UPDATED","BALANCE_UPDATED","BILLABLE_RATE_UPDATED","CLIENT_DELETED","CLIENT_UPDATED","COST_RATE_UPDATED","EXPENSE_CREATED","EXPENSE_DELETED","EXPENSE_RESTORED","EXPENSE_UPDATED","INVOICE_UPDATED","LIMITED_USERS_ADDED_TO_WORKSPACE","NEW_APPROVAL_REQUEST","NEW_CLIENT","NEW_INVOICE","NEW_PROJECT","NEW_TAG","NEW_TASK","NEW_TIME_ENTRY","NEW_TIMER_STARTED","PROJECT_DELETED","PROJECT_UPDATED","TAG_DELETED","TAG_UPDATED","TASK_DELETED","TASK_UPDATED","TIME_ENTRY_DELETED","TIME_ENTRY_RESTORED","TIME_ENTRY_SPLIT","TIME_ENTRY_UPDATED","TIME_OFF_REQUEST_APPROVED","TIME_OFF_REQUEST_REJECTED","TIME_OFF_REQUEST_STARTED","TIME_OFF_REQUEST_UPDATED","TIME_OFF_REQUEST_WITHDRAWN","TIME_OFF_REQUESTED","TIMER_STOPPED","USER_ACTIVATED_ON_WORKSPACE","USER_DEACTIVATED_ON_WORKSPACE","USER_DELETED_FROM_WORKSPACE","USER_EMAIL_CHANGED","USER_GROUP_CREATED","USER_GROUP_DELETED","USER_GROUP_UPDATED","USER_JOINED_WORKSPACE","USER_UPDATED","USERS_INVITED_TO_WORKSPACE"],"description":"Clockify event that triggers webhook is sending to specified url. Url is constructed by concatenating addon 'baseUrl' and 'webhook.path'."},"path":{"type":"string","minLength":1,"description":"Path to addon endpoint designated for receiving webhooks from Clockify side. Path is just part of url to which webhook will be sent. Full url is constructed by concatenating addon 'baseUrl' and path.","example":["/clockify/webhooks","/webhooks/time-entries/","/triggers"]}},"required":["event","path"]};
const schema92 = {"type":"object","description":"UI element shown in Clockify web app. It serves as a placeholder for addon app i.e. addon app will be rendered inside Clockify component.","properties":{"type":{"type":"string","description":"Specifies which kind of component will be rendered. If component is 'tab', it also comes with the name of Clockify page where 'tab' component will be rendered.","enum":["sidebar","widget","timeoff.tab","schedule.tab","approvals.tab","reports.tab","activity.tab","team.tab","projects.tab","invoices.action","timeentries.action.uiblocks"]},"options":{"type":"object","description":"If you want to define some component-specific options for component that holds your addon app, this is the place to define them."},"label":{"type":"string","description":"Label of the component e.g. if component is 'tab', value of 'label' property will be shown in UI. Label is not required for WIDGET component type."},"accessLevel":{"description":"Specifies who can access addon component. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"path":{"type":"string","minLength":1,"description":"Path to addon web app that will be rendered inside Clockify component. Path is part of the url from which component content will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"iconPath":{"type":"string","description":"Path to addon hosted image which will serve as an icon for Clockify component. Path is part of the url from which the image will be served. Full url is constructed by concatenating addon 'baseUrl' and path."},"width":{"type":"integer","description":"Defines rendered component width expressed in 'vw'. Applicable only to WIDGET components."},"height":{"type":"integer","description":"Defines rendered component height expressed in 'vw'. Applicable only to WIDGET components."}},"required":["type","accessLevel","path","label"]};
const schema93 = {"type":"string","minLength":1,"description":"Path to addon endpoint designated for serving addon hosted settings. Path is just a part of the url from which addon hosted settings are served. Full url is constructed by concatenating addon 'baseUrl' and path."};
const schema94 = {"type":"object","description":"Top level settings property. All settings grouped in tabs are defined here.","properties":{"tabs":{"type":"array","items":{"$ref":"#/definitions/settingsTab"},"minItems":1}},"required":["tabs"]};
const schema95 = {"type":"object","description":"Serves as top level of hierarchy when defining settings. Tabs cannot be nested in other tabs or groups.","properties":{"id":{"type":"string","minLength":1,"description":"Tab identifier."},"name":{"type":"string","minLength":1,"description":"Tab name shown in UI."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings and groups contained in tab."},"groups":{"type":"array","description":"List of setting groups contained in tab.","items":{"$ref":"#/definitions/settingsGroup"}},"settings":{"type":"array","description":"List of settings contained in tab","items":{"$ref":"#/definitions/setting"}}},"required":["id","name"]};
const schema96 = {"type":"object","description":"Setting banner that shows info about setting group or tab. It is shown as a blue banner before all settings contained in a given group.","properties":{"title":{"type":"string","minLength":1,"description":"Text shown in banner."}},"required":["title"]};
const schema99 = {"description":"This is definition of Clockify addon setting. Each setting must have id, name, type and value. Value and type of setting must be compatible.","type":"object","properties":{"id":{"type":"string","minLength":1,"description":"Setting unique identifier."},"name":{"type":"string","minLength":1,"description":"Setting name."},"description":{"type":"string","description":"Brief description of setting. What is it used for, what does it affect, etc."},"placeholder":{"type":"string","description":"Text that is shown in UI form field if setting has no value."},"accessLevel":{"description":"Specifies who can access addon settings. You can either choose to give access only to Clockify workspace admins, or everyone.","type":"string","enum":["ADMINS","EVERYONE"]},"type":{"type":"string","description":"Specifies setting value type. Each type is shown differently in UI and value must be compatible with a specified type e.g. if 'type' is TXT, 'value' must be 'string', if 'type' is DROPDOWN, 'value' must be 'array'.","enum":["TXT","NUMBER","DROPDOWN_SINGLE","DROPDOWN_MULTIPLE","CHECKBOX","LINK","USER_DROPDOWN_SINGLE","USER_DROPDOWN_MULTIPLE"]},"key":{"type":"string","description":"Serves as key for setting that represents key-value pair e.g. if you have documentation addon which shows document corresponding to the Clockify page i.e. you need to match the Clockify page to the url of the document describing how to use that page. In that case, key would be 'Clockify page', and 'value' would be 'url of the document'."},"value":{"type":["string","number","array","boolean"],"minLength":1,"minItems":1,"description":"Value of the setting. Value must be of type 'setting.type' e.g. For USER_DROPDOWN, value will be the user ID of the installer upon installation."},"allowedValues":{"type":"array","description":"Required if 'setting.type' is DROPDOWN_SINGLE or DROPDOWN_MULTIPLE. Specifies which options will be shown in dropdown."},"required":{"type":"boolean","description":"Toggles whether setting value is required or not."},"copyable":{"type":"boolean","description":"Toggles whether setting value will be shown with 'Copy' button for easier copying."},"readOnly":{"type":"boolean","description":"Toggles whether setting value is read-only i.e. setting value cannot be updated."}},"required":["id","name","accessLevel","type","value"]};
const schema97 = {"type":"object","description":"Serves as another level of hierarchy when defining settings. Group can be part of tabs, and one tab can contain multiple groups.","properties":{"id":{"type":"string","minLength":1,"description":"Group identifier."},"title":{"type":"string","minLength":1,"description":"Group title. Shown in UI."},"description":{"type":"string","description":"Brief description of the settings that given group contains."},"header":{"$ref":"#/definitions/settingsHeader","description":"Banner with info text shown before all settings that given group contains."},"settings":{"type":"array","description":"List of settings the group contains","minItems":1,"items":{"$ref":"#/definitions/setting"}}},"required":["id","title","settings"]};

function validate48(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.title === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.settings === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "settings"},message:"must have required property '"+"settings"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
else {
const err4 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
if(data.title !== undefined){
let data1 = data.title;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err5 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
else {
const err6 = {instancePath:instancePath+"/title",schemaPath:"#/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err7 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
if(data.header !== undefined){
let data3 = data.header;
if(data3 && typeof data3 == "object" && !Array.isArray(data3)){
if(data3.title === undefined){
const err8 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
if(data3.title !== undefined){
let data4 = data3.title;
if(typeof data4 === "string"){
if(func2(data4) < 1){
const err9 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
else {
const err10 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
}
else {
const err11 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
if(data.settings !== undefined){
let data5 = data.settings;
if(Array.isArray(data5)){
if(data5.length < 1){
const err12 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(data6 && typeof data6 == "object" && !Array.isArray(data6)){
if(data6.id === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data6.name === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data6.accessLevel === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data6.type === undefined){
const err16 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
if(data6.value === undefined){
const err17 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(data6.id !== undefined){
let data7 = data6.id;
if(typeof data7 === "string"){
if(func2(data7) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i0+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data6.name !== undefined){
let data8 = data6.name;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err20 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
else {
const err21 = {instancePath:instancePath+"/settings/" + i0+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data6.description !== undefined){
if(typeof data6.description !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i0+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data6.placeholder !== undefined){
if(typeof data6.placeholder !== "string"){
const err23 = {instancePath:instancePath+"/settings/" + i0+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data6.accessLevel !== undefined){
let data11 = data6.accessLevel;
if(typeof data11 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((data11 === "ADMINS") || (data11 === "EVERYONE"))){
const err25 = {instancePath:instancePath+"/settings/" + i0+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema99.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data6.type !== undefined){
let data12 = data6.type;
if(typeof data12 !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
if(!((((((((data12 === "TXT") || (data12 === "NUMBER")) || (data12 === "DROPDOWN_SINGLE")) || (data12 === "DROPDOWN_MULTIPLE")) || (data12 === "CHECKBOX")) || (data12 === "LINK")) || (data12 === "USER_DROPDOWN_SINGLE")) || (data12 === "USER_DROPDOWN_MULTIPLE"))){
const err27 = {instancePath:instancePath+"/settings/" + i0+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema99.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
}
if(data6.key !== undefined){
if(typeof data6.key !== "string"){
const err28 = {instancePath:instancePath+"/settings/" + i0+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(data6.value !== undefined){
let data14 = data6.value;
if((((typeof data14 !== "string") && (!(typeof data14 == "number"))) && (!(Array.isArray(data14)))) && (typeof data14 !== "boolean")){
const err29 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema99.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
if(typeof data14 === "string"){
if(func2(data14) < 1){
const err30 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(Array.isArray(data14)){
if(data14.length < 1){
const err31 = {instancePath:instancePath+"/settings/" + i0+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
}
if(data6.allowedValues !== undefined){
if(!(Array.isArray(data6.allowedValues))){
const err32 = {instancePath:instancePath+"/settings/" + i0+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data6.required !== undefined){
if(typeof data6.required !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i0+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
if(data6.copyable !== undefined){
if(typeof data6.copyable !== "boolean"){
const err34 = {instancePath:instancePath+"/settings/" + i0+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
if(data6.readOnly !== undefined){
if(typeof data6.readOnly !== "boolean"){
const err35 = {instancePath:instancePath+"/settings/" + i0+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath:instancePath+"/settings/" + i0,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
}
else {
const err37 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
validate48.errors = vErrors;
return errors === 0;
}


function validate47(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.id === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.id !== undefined){
let data0 = data.id;
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err2 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
else {
const err3 = {instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
}
if(data.name !== undefined){
let data1 = data.name;
if(typeof data1 === "string"){
if(func2(data1) < 1){
const err4 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
}
else {
const err5 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(data.header !== undefined){
let data2 = data.header;
if(data2 && typeof data2 == "object" && !Array.isArray(data2)){
if(data2.title === undefined){
const err6 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/required",keyword:"required",params:{missingProperty: "title"},message:"must have required property '"+"title"+"'"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
if(data2.title !== undefined){
let data3 = data2.title;
if(typeof data3 === "string"){
if(func2(data3) < 1){
const err7 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
else {
const err8 = {instancePath:instancePath+"/header/title",schemaPath:"#/definitions/settingsHeader/properties/title/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
}
else {
const err9 = {instancePath:instancePath+"/header",schemaPath:"#/definitions/settingsHeader/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.groups !== undefined){
let data4 = data.groups;
if(Array.isArray(data4)){
const len0 = data4.length;
for(let i0=0; i0<len0; i0++){
if(!(validate48(data4[i0], {instancePath:instancePath+"/groups/" + i0,parentData:data4,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate48.errors : vErrors.concat(validate48.errors);
errors = vErrors.length;
}
}
}
else {
const err10 = {instancePath:instancePath+"/groups",schemaPath:"#/properties/groups/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
}
if(data.settings !== undefined){
let data6 = data.settings;
if(Array.isArray(data6)){
const len1 = data6.length;
for(let i1=0; i1<len1; i1++){
let data7 = data6[i1];
if(data7 && typeof data7 == "object" && !Array.isArray(data7)){
if(data7.id === undefined){
const err11 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "id"},message:"must have required property '"+"id"+"'"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
if(data7.name === undefined){
const err12 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
if(data7.accessLevel === undefined){
const err13 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(data7.type === undefined){
const err14 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
if(data7.value === undefined){
const err15 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/required",keyword:"required",params:{missingProperty: "value"},message:"must have required property '"+"value"+"'"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(data7.id !== undefined){
let data8 = data7.id;
if(typeof data8 === "string"){
if(func2(data8) < 1){
const err16 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
else {
const err17 = {instancePath:instancePath+"/settings/" + i1+"/id",schemaPath:"#/definitions/setting/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
}
if(data7.name !== undefined){
let data9 = data7.name;
if(typeof data9 === "string"){
if(func2(data9) < 1){
const err18 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
else {
const err19 = {instancePath:instancePath+"/settings/" + i1+"/name",schemaPath:"#/definitions/setting/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
}
}
if(data7.description !== undefined){
if(typeof data7.description !== "string"){
const err20 = {instancePath:instancePath+"/settings/" + i1+"/description",schemaPath:"#/definitions/setting/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data7.placeholder !== undefined){
if(typeof data7.placeholder !== "string"){
const err21 = {instancePath:instancePath+"/settings/" + i1+"/placeholder",schemaPath:"#/definitions/setting/properties/placeholder/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data7.accessLevel !== undefined){
let data12 = data7.accessLevel;
if(typeof data12 !== "string"){
const err22 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
if(!((data12 === "ADMINS") || (data12 === "EVERYONE"))){
const err23 = {instancePath:instancePath+"/settings/" + i1+"/accessLevel",schemaPath:"#/definitions/setting/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema99.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
}
if(data7.type !== undefined){
let data13 = data7.type;
if(typeof data13 !== "string"){
const err24 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(!((((((((data13 === "TXT") || (data13 === "NUMBER")) || (data13 === "DROPDOWN_SINGLE")) || (data13 === "DROPDOWN_MULTIPLE")) || (data13 === "CHECKBOX")) || (data13 === "LINK")) || (data13 === "USER_DROPDOWN_SINGLE")) || (data13 === "USER_DROPDOWN_MULTIPLE"))){
const err25 = {instancePath:instancePath+"/settings/" + i1+"/type",schemaPath:"#/definitions/setting/properties/type/enum",keyword:"enum",params:{allowedValues: schema99.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
if(data7.key !== undefined){
if(typeof data7.key !== "string"){
const err26 = {instancePath:instancePath+"/settings/" + i1+"/key",schemaPath:"#/definitions/setting/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data7.value !== undefined){
let data15 = data7.value;
if((((typeof data15 !== "string") && (!(typeof data15 == "number"))) && (!(Array.isArray(data15)))) && (typeof data15 !== "boolean")){
const err27 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/type",keyword:"type",params:{type: schema99.properties.value.type},message:"must be string,number,array,boolean"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(typeof data15 === "string"){
if(func2(data15) < 1){
const err28 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
if(Array.isArray(data15)){
if(data15.length < 1){
const err29 = {instancePath:instancePath+"/settings/" + i1+"/value",schemaPath:"#/definitions/setting/properties/value/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
}
if(data7.allowedValues !== undefined){
if(!(Array.isArray(data7.allowedValues))){
const err30 = {instancePath:instancePath+"/settings/" + i1+"/allowedValues",schemaPath:"#/definitions/setting/properties/allowedValues/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
}
}
if(data7.required !== undefined){
if(typeof data7.required !== "boolean"){
const err31 = {instancePath:instancePath+"/settings/" + i1+"/required",schemaPath:"#/definitions/setting/properties/required/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data7.copyable !== undefined){
if(typeof data7.copyable !== "boolean"){
const err32 = {instancePath:instancePath+"/settings/" + i1+"/copyable",schemaPath:"#/definitions/setting/properties/copyable/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
}
if(data7.readOnly !== undefined){
if(typeof data7.readOnly !== "boolean"){
const err33 = {instancePath:instancePath+"/settings/" + i1+"/readOnly",schemaPath:"#/definitions/setting/properties/readOnly/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
}
}
else {
const err34 = {instancePath:instancePath+"/settings/" + i1,schemaPath:"#/definitions/setting/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
}
}
else {
const err35 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
}
else {
const err36 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
validate47.errors = vErrors;
return errors === 0;
}


function validate46(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.tabs === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "tabs"},message:"must have required property '"+"tabs"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.tabs !== undefined){
let data0 = data.tabs;
if(Array.isArray(data0)){
if(data0.length < 1){
const err1 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
const len0 = data0.length;
for(let i0=0; i0<len0; i0++){
if(!(validate47(data0[i0], {instancePath:instancePath+"/tabs/" + i0,parentData:data0,parentDataProperty:i0,rootData}))){
vErrors = vErrors === null ? validate47.errors : vErrors.concat(validate47.errors);
errors = vErrors.length;
}
}
}
else {
const err2 = {instancePath:instancePath+"/tabs",schemaPath:"#/properties/tabs/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
}
}
else {
const err3 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
validate46.errors = vErrors;
return errors === 0;
}


function validate45(data, {instancePath="", parentData, parentDataProperty, rootData=data}={}){
let vErrors = null;
let errors = 0;
if(data && typeof data == "object" && !Array.isArray(data)){
if(data.key === undefined){
const err0 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "key"},message:"must have required property '"+"key"+"'"};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
if(data.name === undefined){
const err1 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "name"},message:"must have required property '"+"name"+"'"};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
if(data.baseUrl === undefined){
const err2 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "baseUrl"},message:"must have required property '"+"baseUrl"+"'"};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
if(data.minimalSubscriptionPlan === undefined){
const err3 = {instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: "minimalSubscriptionPlan"},message:"must have required property '"+"minimalSubscriptionPlan"+"'"};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
if(data.schemaVersion !== undefined){
let data0 = data.schemaVersion;
if((typeof data0 !== "string") && (!((typeof data0 == "number") && (!(data0 % 1) && !isNaN(data0))))){
const err4 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/type",keyword:"type",params:{type: schema86.properties.schemaVersion.type},message:"must be string,integer"};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
if(typeof data0 == "number"){
if(data0 < 1 || isNaN(data0)){
const err5 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minimum",keyword:"minimum",params:{comparison: ">=", limit: 1},message:"must be >= 1"};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
}
if(typeof data0 === "string"){
if(func2(data0) < 1){
const err6 = {instancePath:instancePath+"/schemaVersion",schemaPath:"#/properties/schemaVersion/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err6];
}
else {
vErrors.push(err6);
}
errors++;
}
}
}
if(data.key !== undefined){
let data1 = data.key;
if(typeof data1 === "string"){
if(func2(data1) > 50){
const err7 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
if(func2(data1) < 2){
const err8 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/minLength",keyword:"minLength",params:{limit: 2},message:"must NOT have fewer than 2 characters"};
if(vErrors === null){
vErrors = [err8];
}
else {
vErrors.push(err8);
}
errors++;
}
}
else {
const err9 = {instancePath:instancePath+"/key",schemaPath:"#/properties/key/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
}
if(data.name !== undefined){
let data2 = data.name;
if(typeof data2 === "string"){
if(func2(data2) > 50){
const err10 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/maxLength",keyword:"maxLength",params:{limit: 50},message:"must NOT have more than 50 characters"};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
if(func2(data2) < 1){
const err11 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
}
else {
const err12 = {instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
}
if(data.baseUrl !== undefined){
let data3 = data.baseUrl;
if(typeof data3 === "string"){
if(!pattern0.test(data3)){
const err13 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/pattern",keyword:"pattern",params:{pattern: "^https?://"},message:"must match pattern \""+"^https?://"+"\""};
if(vErrors === null){
vErrors = [err13];
}
else {
vErrors.push(err13);
}
errors++;
}
if(!(formats0.validate(data3))){
const err14 = {instancePath:instancePath+"/baseUrl",schemaPath:"#/definitions/url/format",keyword:"format",params:{format: "uri"},message:"must match format \""+"uri"+"\""};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
}
}
if(data.minimalSubscriptionPlan !== undefined){
let data4 = data.minimalSubscriptionPlan;
if(typeof data4 !== "string"){
const err15 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err15];
}
else {
vErrors.push(err15);
}
errors++;
}
if(!(((((data4 === "FREE") || (data4 === "BASIC")) || (data4 === "STANDARD")) || (data4 === "PRO")) || (data4 === "ENTERPRISE"))){
const err16 = {instancePath:instancePath+"/minimalSubscriptionPlan",schemaPath:"#/definitions/minimalSubscriptionPlan/enum",keyword:"enum",params:{allowedValues: schema88.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
}
if(data.scopes !== undefined){
let data5 = data.scopes;
if(Array.isArray(data5)){
const len0 = data5.length;
for(let i0=0; i0<len0; i0++){
let data6 = data5[i0];
if(typeof data6 !== "string"){
const err17 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err17];
}
else {
vErrors.push(err17);
}
errors++;
}
if(!((((((((((((((((((((((((((((((data6 === "CLIENT_READ") || (data6 === "CLIENT_WRITE")) || (data6 === "PROJECT_READ")) || (data6 === "PROJECT_WRITE")) || (data6 === "TAG_READ")) || (data6 === "TAG_WRITE")) || (data6 === "TASK_READ")) || (data6 === "TASK_WRITE")) || (data6 === "TIME_ENTRY_READ")) || (data6 === "TIME_ENTRY_WRITE")) || (data6 === "EXPENSE_READ")) || (data6 === "EXPENSE_WRITE")) || (data6 === "INVOICE_READ")) || (data6 === "INVOICE_WRITE")) || (data6 === "USER_READ")) || (data6 === "USER_WRITE")) || (data6 === "GROUP_READ")) || (data6 === "GROUP_WRITE")) || (data6 === "WORKSPACE_READ")) || (data6 === "WORKSPACE_WRITE")) || (data6 === "CUSTOM_FIELDS_READ")) || (data6 === "CUSTOM_FIELDS_WRITE")) || (data6 === "APPROVAL_READ")) || (data6 === "APPROVAL_WRITE")) || (data6 === "SCHEDULING_READ")) || (data6 === "SCHEDULING_WRITE")) || (data6 === "REPORTS_READ")) || (data6 === "REPORTS_WRITE")) || (data6 === "TIME_OFF_READ")) || (data6 === "TIME_OFF_WRITE"))){
const err18 = {instancePath:instancePath+"/scopes/" + i0,schemaPath:"#/definitions/scope/enum",keyword:"enum",params:{allowedValues: schema89.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
}
let i1 = data5.length;
let j0;
if(i1 > 1){
outer0:
for(;i1--;){
for(j0 = i1; j0--;){
if(func0(data5[i1], data5[j0])){
const err19 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/uniqueItems",keyword:"uniqueItems",params:{i: i1, j: j0},message:"must NOT have duplicate items (items ## "+j0+" and "+i1+" are identical)"};
if(vErrors === null){
vErrors = [err19];
}
else {
vErrors.push(err19);
}
errors++;
break outer0;
}
}
}
}
}
else {
const err20 = {instancePath:instancePath+"/scopes",schemaPath:"#/properties/scopes/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err20];
}
else {
vErrors.push(err20);
}
errors++;
}
}
if(data.description !== undefined){
if(typeof data.description !== "string"){
const err21 = {instancePath:instancePath+"/description",schemaPath:"#/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err21];
}
else {
vErrors.push(err21);
}
errors++;
}
}
if(data.iconPath !== undefined){
if(typeof data.iconPath !== "string"){
const err22 = {instancePath:instancePath+"/iconPath",schemaPath:"#/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err22];
}
else {
vErrors.push(err22);
}
errors++;
}
}
if(data.lifecycle !== undefined){
let data9 = data.lifecycle;
if(Array.isArray(data9)){
const len1 = data9.length;
for(let i2=0; i2<len1; i2++){
let data10 = data9[i2];
if(data10 && typeof data10 == "object" && !Array.isArray(data10)){
if(data10.path === undefined){
const err23 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err23];
}
else {
vErrors.push(err23);
}
errors++;
}
if(data10.type === undefined){
const err24 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err24];
}
else {
vErrors.push(err24);
}
errors++;
}
if(data10.path !== undefined){
let data11 = data10.path;
if(typeof data11 === "string"){
if(func2(data11) < 1){
const err25 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err25];
}
else {
vErrors.push(err25);
}
errors++;
}
}
else {
const err26 = {instancePath:instancePath+"/lifecycle/" + i2+"/path",schemaPath:"#/definitions/lifecycle/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err26];
}
else {
vErrors.push(err26);
}
errors++;
}
}
if(data10.type !== undefined){
let data12 = data10.type;
if(typeof data12 !== "string"){
const err27 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err27];
}
else {
vErrors.push(err27);
}
errors++;
}
if(!((((data12 === "INSTALLED") || (data12 === "DELETED")) || (data12 === "SETTINGS_UPDATED")) || (data12 === "STATUS_CHANGED"))){
const err28 = {instancePath:instancePath+"/lifecycle/" + i2+"/type",schemaPath:"#/definitions/lifecycle/properties/type/enum",keyword:"enum",params:{allowedValues: schema90.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err28];
}
else {
vErrors.push(err28);
}
errors++;
}
}
}
else {
const err29 = {instancePath:instancePath+"/lifecycle/" + i2,schemaPath:"#/definitions/lifecycle/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err29];
}
else {
vErrors.push(err29);
}
errors++;
}
}
let i3 = data9.length;
let j1;
if(i3 > 1){
outer1:
for(;i3--;){
for(j1 = i3; j1--;){
if(func0(data9[i3], data9[j1])){
const err30 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/uniqueItems",keyword:"uniqueItems",params:{i: i3, j: j1},message:"must NOT have duplicate items (items ## "+j1+" and "+i3+" are identical)"};
if(vErrors === null){
vErrors = [err30];
}
else {
vErrors.push(err30);
}
errors++;
break outer1;
}
}
}
}
}
else {
const err31 = {instancePath:instancePath+"/lifecycle",schemaPath:"#/properties/lifecycle/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err31];
}
else {
vErrors.push(err31);
}
errors++;
}
}
if(data.webhooks !== undefined){
let data13 = data.webhooks;
if(Array.isArray(data13)){
const len2 = data13.length;
for(let i4=0; i4<len2; i4++){
let data14 = data13[i4];
if(data14 && typeof data14 == "object" && !Array.isArray(data14)){
if(data14.event === undefined){
const err32 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "event"},message:"must have required property '"+"event"+"'"};
if(vErrors === null){
vErrors = [err32];
}
else {
vErrors.push(err32);
}
errors++;
}
if(data14.path === undefined){
const err33 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err33];
}
else {
vErrors.push(err33);
}
errors++;
}
if(data14.event !== undefined){
let data15 = data14.event;
if(typeof data15 !== "string"){
const err34 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err34];
}
else {
vErrors.push(err34);
}
errors++;
}
if(!(((((((((((((((((((((((((((((((((((((((((((((((((((data15 === "APPROVAL_REQUEST_STATUS_UPDATED") || (data15 === "ASSIGNMENT_CREATED")) || (data15 === "ASSIGNMENT_DELETED")) || (data15 === "ASSIGNMENT_PUBLISHED")) || (data15 === "ASSIGNMENT_UPDATED")) || (data15 === "BALANCE_UPDATED")) || (data15 === "BILLABLE_RATE_UPDATED")) || (data15 === "CLIENT_DELETED")) || (data15 === "CLIENT_UPDATED")) || (data15 === "COST_RATE_UPDATED")) || (data15 === "EXPENSE_CREATED")) || (data15 === "EXPENSE_DELETED")) || (data15 === "EXPENSE_RESTORED")) || (data15 === "EXPENSE_UPDATED")) || (data15 === "INVOICE_UPDATED")) || (data15 === "LIMITED_USERS_ADDED_TO_WORKSPACE")) || (data15 === "NEW_APPROVAL_REQUEST")) || (data15 === "NEW_CLIENT")) || (data15 === "NEW_INVOICE")) || (data15 === "NEW_PROJECT")) || (data15 === "NEW_TAG")) || (data15 === "NEW_TASK")) || (data15 === "NEW_TIME_ENTRY")) || (data15 === "NEW_TIMER_STARTED")) || (data15 === "PROJECT_DELETED")) || (data15 === "PROJECT_UPDATED")) || (data15 === "TAG_DELETED")) || (data15 === "TAG_UPDATED")) || (data15 === "TASK_DELETED")) || (data15 === "TASK_UPDATED")) || (data15 === "TIME_ENTRY_DELETED")) || (data15 === "TIME_ENTRY_RESTORED")) || (data15 === "TIME_ENTRY_SPLIT")) || (data15 === "TIME_ENTRY_UPDATED")) || (data15 === "TIME_OFF_REQUEST_APPROVED")) || (data15 === "TIME_OFF_REQUEST_REJECTED")) || (data15 === "TIME_OFF_REQUEST_STARTED")) || (data15 === "TIME_OFF_REQUEST_UPDATED")) || (data15 === "TIME_OFF_REQUEST_WITHDRAWN")) || (data15 === "TIME_OFF_REQUESTED")) || (data15 === "TIMER_STOPPED")) || (data15 === "USER_ACTIVATED_ON_WORKSPACE")) || (data15 === "USER_DEACTIVATED_ON_WORKSPACE")) || (data15 === "USER_DELETED_FROM_WORKSPACE")) || (data15 === "USER_EMAIL_CHANGED")) || (data15 === "USER_GROUP_CREATED")) || (data15 === "USER_GROUP_DELETED")) || (data15 === "USER_GROUP_UPDATED")) || (data15 === "USER_JOINED_WORKSPACE")) || (data15 === "USER_UPDATED")) || (data15 === "USERS_INVITED_TO_WORKSPACE"))){
const err35 = {instancePath:instancePath+"/webhooks/" + i4+"/event",schemaPath:"#/definitions/webhook/properties/event/enum",keyword:"enum",params:{allowedValues: schema91.properties.event.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err35];
}
else {
vErrors.push(err35);
}
errors++;
}
}
if(data14.path !== undefined){
let data16 = data14.path;
if(typeof data16 === "string"){
if(func2(data16) < 1){
const err36 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err36];
}
else {
vErrors.push(err36);
}
errors++;
}
}
else {
const err37 = {instancePath:instancePath+"/webhooks/" + i4+"/path",schemaPath:"#/definitions/webhook/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err37];
}
else {
vErrors.push(err37);
}
errors++;
}
}
}
else {
const err38 = {instancePath:instancePath+"/webhooks/" + i4,schemaPath:"#/definitions/webhook/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err38];
}
else {
vErrors.push(err38);
}
errors++;
}
}
let i5 = data13.length;
let j2;
if(i5 > 1){
outer2:
for(;i5--;){
for(j2 = i5; j2--;){
if(func0(data13[i5], data13[j2])){
const err39 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/uniqueItems",keyword:"uniqueItems",params:{i: i5, j: j2},message:"must NOT have duplicate items (items ## "+j2+" and "+i5+" are identical)"};
if(vErrors === null){
vErrors = [err39];
}
else {
vErrors.push(err39);
}
errors++;
break outer2;
}
}
}
}
}
else {
const err40 = {instancePath:instancePath+"/webhooks",schemaPath:"#/properties/webhooks/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err40];
}
else {
vErrors.push(err40);
}
errors++;
}
}
if(data.components !== undefined){
let data17 = data.components;
if(Array.isArray(data17)){
const len3 = data17.length;
for(let i6=0; i6<len3; i6++){
let data18 = data17[i6];
if(data18 && typeof data18 == "object" && !Array.isArray(data18)){
if(data18.type === undefined){
const err41 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "type"},message:"must have required property '"+"type"+"'"};
if(vErrors === null){
vErrors = [err41];
}
else {
vErrors.push(err41);
}
errors++;
}
if(data18.accessLevel === undefined){
const err42 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "accessLevel"},message:"must have required property '"+"accessLevel"+"'"};
if(vErrors === null){
vErrors = [err42];
}
else {
vErrors.push(err42);
}
errors++;
}
if(data18.path === undefined){
const err43 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "path"},message:"must have required property '"+"path"+"'"};
if(vErrors === null){
vErrors = [err43];
}
else {
vErrors.push(err43);
}
errors++;
}
if(data18.label === undefined){
const err44 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/required",keyword:"required",params:{missingProperty: "label"},message:"must have required property '"+"label"+"'"};
if(vErrors === null){
vErrors = [err44];
}
else {
vErrors.push(err44);
}
errors++;
}
if(data18.type !== undefined){
let data19 = data18.type;
if(typeof data19 !== "string"){
const err45 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err45];
}
else {
vErrors.push(err45);
}
errors++;
}
if(!(((((((((((data19 === "sidebar") || (data19 === "widget")) || (data19 === "timeoff.tab")) || (data19 === "schedule.tab")) || (data19 === "approvals.tab")) || (data19 === "reports.tab")) || (data19 === "activity.tab")) || (data19 === "team.tab")) || (data19 === "projects.tab")) || (data19 === "invoices.action")) || (data19 === "timeentries.action.uiblocks"))){
const err46 = {instancePath:instancePath+"/components/" + i6+"/type",schemaPath:"#/definitions/component/properties/type/enum",keyword:"enum",params:{allowedValues: schema92.properties.type.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err46];
}
else {
vErrors.push(err46);
}
errors++;
}
}
if(data18.options !== undefined){
let data20 = data18.options;
if(!(data20 && typeof data20 == "object" && !Array.isArray(data20))){
const err47 = {instancePath:instancePath+"/components/" + i6+"/options",schemaPath:"#/definitions/component/properties/options/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err47];
}
else {
vErrors.push(err47);
}
errors++;
}
}
if(data18.label !== undefined){
if(typeof data18.label !== "string"){
const err48 = {instancePath:instancePath+"/components/" + i6+"/label",schemaPath:"#/definitions/component/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err48];
}
else {
vErrors.push(err48);
}
errors++;
}
}
if(data18.accessLevel !== undefined){
let data22 = data18.accessLevel;
if(typeof data22 !== "string"){
const err49 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err49];
}
else {
vErrors.push(err49);
}
errors++;
}
if(!((data22 === "ADMINS") || (data22 === "EVERYONE"))){
const err50 = {instancePath:instancePath+"/components/" + i6+"/accessLevel",schemaPath:"#/definitions/component/properties/accessLevel/enum",keyword:"enum",params:{allowedValues: schema92.properties.accessLevel.enum},message:"must be equal to one of the allowed values"};
if(vErrors === null){
vErrors = [err50];
}
else {
vErrors.push(err50);
}
errors++;
}
}
if(data18.path !== undefined){
let data23 = data18.path;
if(typeof data23 === "string"){
if(func2(data23) < 1){
const err51 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err51];
}
else {
vErrors.push(err51);
}
errors++;
}
}
else {
const err52 = {instancePath:instancePath+"/components/" + i6+"/path",schemaPath:"#/definitions/component/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err52];
}
else {
vErrors.push(err52);
}
errors++;
}
}
if(data18.iconPath !== undefined){
if(typeof data18.iconPath !== "string"){
const err53 = {instancePath:instancePath+"/components/" + i6+"/iconPath",schemaPath:"#/definitions/component/properties/iconPath/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err53];
}
else {
vErrors.push(err53);
}
errors++;
}
}
if(data18.width !== undefined){
let data25 = data18.width;
if(!((typeof data25 == "number") && (!(data25 % 1) && !isNaN(data25)))){
const err54 = {instancePath:instancePath+"/components/" + i6+"/width",schemaPath:"#/definitions/component/properties/width/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err54];
}
else {
vErrors.push(err54);
}
errors++;
}
}
if(data18.height !== undefined){
let data26 = data18.height;
if(!((typeof data26 == "number") && (!(data26 % 1) && !isNaN(data26)))){
const err55 = {instancePath:instancePath+"/components/" + i6+"/height",schemaPath:"#/definitions/component/properties/height/type",keyword:"type",params:{type: "integer"},message:"must be integer"};
if(vErrors === null){
vErrors = [err55];
}
else {
vErrors.push(err55);
}
errors++;
}
}
}
else {
const err56 = {instancePath:instancePath+"/components/" + i6,schemaPath:"#/definitions/component/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err56];
}
else {
vErrors.push(err56);
}
errors++;
}
}
let i7 = data17.length;
let j3;
if(i7 > 1){
outer3:
for(;i7--;){
for(j3 = i7; j3--;){
if(func0(data17[i7], data17[j3])){
const err57 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/uniqueItems",keyword:"uniqueItems",params:{i: i7, j: j3},message:"must NOT have duplicate items (items ## "+j3+" and "+i7+" are identical)"};
if(vErrors === null){
vErrors = [err57];
}
else {
vErrors.push(err57);
}
errors++;
break outer3;
}
}
}
}
}
else {
const err58 = {instancePath:instancePath+"/components",schemaPath:"#/properties/components/type",keyword:"type",params:{type: "array"},message:"must be array"};
if(vErrors === null){
vErrors = [err58];
}
else {
vErrors.push(err58);
}
errors++;
}
}
if(data.settings !== undefined){
let data27 = data.settings;
const _errs61 = errors;
let valid22 = false;
const _errs62 = errors;
if(typeof data27 === "string"){
if(func2(data27) < 1){
const err59 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/minLength",keyword:"minLength",params:{limit: 1},message:"must NOT have fewer than 1 characters"};
if(vErrors === null){
vErrors = [err59];
}
else {
vErrors.push(err59);
}
errors++;
}
}
else {
const err60 = {instancePath:instancePath+"/settings",schemaPath:"#/definitions/selfHostedSettings/type",keyword:"type",params:{type: "string"},message:"must be string"};
if(vErrors === null){
vErrors = [err60];
}
else {
vErrors.push(err60);
}
errors++;
}
var _valid0 = _errs62 === errors;
valid22 = valid22 || _valid0;
if(!valid22){
const _errs65 = errors;
if(!(validate46(data27, {instancePath:instancePath+"/settings",parentData:data,parentDataProperty:"settings",rootData}))){
vErrors = vErrors === null ? validate46.errors : vErrors.concat(validate46.errors);
errors = vErrors.length;
}
var _valid0 = _errs65 === errors;
valid22 = valid22 || _valid0;
}
if(!valid22){
const err61 = {instancePath:instancePath+"/settings",schemaPath:"#/properties/settings/anyOf",keyword:"anyOf",params:{},message:"must match a schema in anyOf"};
if(vErrors === null){
vErrors = [err61];
}
else {
vErrors.push(err61);
}
errors++;
}
else {
errors = _errs61;
if(vErrors !== null){
if(_errs61){
vErrors.length = _errs61;
}
else {
vErrors = null;
}
}
}
}
}
else {
const err62 = {instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"};
if(vErrors === null){
vErrors = [err62];
}
else {
vErrors.push(err62);
}
errors++;
}
validate45.errors = vErrors;
return errors === 0;
}
