const pollMs = 1500;
/** What the server shows in place of a secret or a token, for a whole value or a part of it. */
const mask = /\[(?:redacted|secret|token)\]/;
const $ = (id) => document.getElementById(id);
let state;
let shown;
let page;

function rows(table, items, cells) {
  table.replaceChildren(
    ...items.map((item) => {
      const row = document.createElement("tr");
      for (const [text, kind] of cells(item)) {
        const cell = row.insertCell();
        cell.textContent = text;
        if (kind) cell.className = kind;
      }
      return row;
    }),
  );
}

function choose(select, values, value) {
  if (
    [...select.options].map((option) => option.value).join() !== values.join()
  )
    select.replaceChildren(...values.map((item) => new Option(item, item)));
  if (value !== undefined) select.value = value;
}

function preview() {
  if (page)
    $("preview").src =
      `/__studio/preview?path=${encodeURIComponent(page)}&theme=${$("theme").value}`;
}

async function post(body) {
  const response = await fetch("/__studio/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  $("status").textContent = response.ok
    ? `${result.label}: ${result.status}`
    : result.message;
  await refresh();
}

function field(setting, users) {
  if (setting.type.includes("DROPDOWN")) {
    const select = document.createElement("select");
    const choices = setting.type.startsWith("USER_")
      ? users.map(({ id, name }) => [id, name])
      : (setting.allowedValues ?? []).map((value) => [value, value]);
    select.multiple = setting.type.endsWith("_MULTIPLE");
    select.append(...choices.map(([value, text]) => new Option(text, value)));
    for (const option of select.options)
      option.selected = [setting.value].flat().includes(option.value);
    return [
      select,
      () =>
        select.multiple
          ? [...select.selectedOptions].map((option) => option.value)
          : select.value,
    ];
  }
  const input = document.createElement("input");
  if (setting.type === "CHECKBOX") {
    input.type = "checkbox";
    input.checked = setting.value === true;
    return [input, () => input.checked];
  }
  input.type = setting.type === "NUMBER" ? "number" : "text";
  // Without it, a browser takes whole numbers only. The add-on itself refuses a fraction that it does not take.
  if (setting.type === "NUMBER") input.step = "any";
  input.value = setting.value ?? "";
  return [
    input,
    () => (setting.type === "NUMBER" ? Number(input.value) : input.value),
  ];
}

/** The form shows what the add-on has stored, and the default of a setting that nobody saved. */
function settingsForm(definition, users, saved = {}) {
  $("settings-section").hidden = !definition;
  if (!definition) return;
  const fields = definition.tabs
    .flatMap((tab) => [
      ...(tab.settings ?? []),
      ...(tab.groups ?? []).flatMap((group) => group.settings),
    ])
    .map((setting) => {
      const value = saved[setting.id] ?? setting.value;
      const row = { setting, masked: mask.test(value) };
      const [input, read] = field(
        { ...setting, value: row.masked ? undefined : value },
        users,
      );
      input.oninput = () => (row.masked = false);
      const label = document.createElement("label");
      label.append(
        `${setting.name}${row.masked ? " (stored, not shown)" : ""} `,
        input,
      );
      return Object.assign(row, { read, label });
    });
  const save = document.createElement("button");
  save.textContent = "Save settings";
  $("settings").replaceChildren(...fields.map(({ label }) => label), save);
  $("settings").onsubmit = (event) => {
    event.preventDefault();
    post({
      kind: "settings",
      // A value that the form does not show stays as it is stored until somebody enters another one.
      settings: fields
        .filter(({ masked }) => !masked)
        .map(({ setting, read }) => ({
          id: setting.id,
          name: setting.name,
          value: read(),
        })),
    });
  };
}

function showPayload() {
  const example = state.webhooks[Number($("webhook").value)];
  $("payload").value = example ? JSON.stringify(example.payload, null, 2) : "";
  $("again").disabled = true;
}

async function deliver(again) {
  const example = state.webhooks[Number($("webhook").value)];
  if (!example) return;
  let payload;
  try {
    payload = JSON.parse($("payload").value);
  } catch (error) {
    $("status").textContent = `The payload is not JSON: ${error.message}`;
    return;
  }
  await post({
    kind: "webhook",
    event: example.event,
    path: example.path,
    payload,
    again,
  });
  $("again").disabled = false;
}

function pageButtons() {
  $("pages").replaceChildren(
    ...state.pages.map(({ label, path, accessLevel }) => {
      const button = document.createElement("button");
      button.setAttribute("aria-pressed", String(path === page));
      button.textContent = `${label} (${accessLevel === "ADMINS" ? "admins" : "everyone"})`;
      button.onclick = () => {
        page = path;
        // The buttons stay, so that the pressed one keeps the keyboard's focus.
        for (const other of $("pages").children)
          other.setAttribute("aria-pressed", String(other === button));
        preview();
      };
      return button;
    }),
  );
}

async function refresh() {
  let text;
  try {
    text = await (await fetch("/__studio/state")).text();
  } catch {
    $("status").textContent = "Waiting for the add-on to restart.";
    return;
  }
  if (text === shown) return;
  shown = text;
  const previous = state;
  state = JSON.parse(text);
  const restarted = state.boot !== previous?.boot;
  const same = (key) =>
    JSON.stringify(state[key]) === JSON.stringify(previous?.[key]);
  document.title = `${state.name}: Add-on Studio`;
  $("name").textContent = state.name;
  $("where").textContent = `${state.runtime}, ${state.store}, ${state.origin}`;
  choose($("role"), state.roles, state.session?.role);
  choose($("plan"), state.plans, state.session?.plan);
  choose($("currency"), state.currencies, state.session?.currency);
  choose($("timezone"), state.timeZones, state.session?.timeZone);
  choose($("theme"), state.themes);
  $("failure").hidden = !state.failure;
  $("failure").textContent = state.failure ?? "";
  if (!same("pages")) {
    page = state.pages.some(({ path }) => path === page)
      ? page
      : state.pages[0]?.path;
    pageButtons();
  }
  if (!same("settings") || !same("users") || !same("savedSettings"))
    settingsForm(state.settings, state.users, state.savedSettings?.values);
  if (!same("webhooks")) {
    choose(
      $("webhook"),
      state.webhooks.map((_, index) => String(index)),
    );
    state.webhooks.forEach(
      ({ event, path }, index) =>
        ($("webhook").options[index].textContent = `${event} ${path}`),
    );
    showPayload();
  }
  if (restarted || !same("session")) preview();
  const answer = state.activity.findLast(
    ({ label }) => label === `Page ${page}`,
  );
  $("page-status").textContent =
    answer && answer.status !== "200"
      ? `This page last answered ${answer.status}.`
      : "";
  $("jobs").textContent =
    state.schedules
      .map(({ job, every }) => `${job}: every ${every}`)
      .join(", ") || "No scheduled jobs.";
  const { readiness } = state;
  $("ready").textContent =
    readiness.status === "pending"
      ? "Checking."
      : readiness.ready
        ? "No check failed."
        : "Fix each fail line.";
  rows($("checks"), readiness.checks ?? [], ({ status, id, message }) => [
    [status, status],
    [id],
    [message],
  ]);
  rows(
    $("capabilities"),
    state.capabilities,
    ({ operation, status, evidence, reason }) => [
      [operation],
      [
        status,
        { supported: "pass", restricted: "fail", unknown: "warn" }[status],
      ],
      [evidence],
      [reason],
    ],
  );
  rows($("activity"), state.activity.toReversed(), ({ at, label, status }) => [
    [at.slice(11, 19)],
    [label],
    [status],
  ]);
  rows(
    $("requests"),
    state.requests.toReversed(),
    ({ method, path, status, kind }) => [
      [method],
      [path],
      [String(status)],
      [kind],
    ],
  );
  $("stored").textContent = JSON.stringify(
    {
      installation: state.installation ?? null,
      settings: state.savedSettings ?? null,
    },
    null,
    2,
  );
  $("logs").textContent = state.logs.join("\n");
}

for (const button of document.querySelectorAll("[data-action]"))
  button.onclick = async () => {
    await post(JSON.parse(button.dataset.action));
    preview();
  };
$("send").onclick = () => deliver(false);
$("again").onclick = () => deliver(true);
$("webhook").onchange = showPayload;
$("theme").onchange = preview;
$("role").onchange =
  $("plan").onchange =
  $("currency").onchange =
  $("timezone").onchange =
    () =>
      post({
        kind: "session",
        role: $("role").value,
        plan: $("plan").value,
        currency: $("currency").value,
        timeZone: $("timezone").value,
      });
window.addEventListener("message", (event) => {
  if (
    event.origin === location.origin &&
    event.source === $("preview").contentWindow
  )
    $("status").textContent =
      `Page message: ${String(event.data).slice(0, 200)}`;
});
await refresh();
setInterval(refresh, pollMs);
