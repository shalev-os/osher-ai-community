"use strict";
const byId = (id) => document.getElementById(id);
const chat = byId("chat"), empty = byId("empty"), promptBox = byId("prompt");
const send = byId("send"), feedback = byId("feedback"), note = byId("mode-note");
const svgNamespace = "http://www.w3.org/2000/svg";
function glyph(name) {
  const svg = document.createElementNS(svgNamespace, "svg");
  const use = document.createElementNS(svgNamespace, "use");
  use.setAttribute("href", "#glyph-" + name);
  svg.setAttribute("class", "glyph");
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}
const panel = byId("history-panel"), search = byId("search"), savedList = byId("saved-list");
const historyFeedback = byId("history-feedback"), drawer = byId("history-drawer");
const mobile = matchMedia("(max-width: 760px)"), desktopInput = matchMedia("(pointer: fine)");
let restViewportHeight = 0;
const settings = byId("settings-dialog"), appearance = byId("appearance"), enterSend = byId("enter-send");
const volatilePreferences = new Map();
function getPreference(key) {
  if (volatilePreferences.has(key)) return volatilePreferences.get(key);
  try { return localStorage.getItem("osher-ui-" + key); } catch { return null; }
}
function setPreference(key, value) {
  volatilePreferences.set(key, value);
  try { localStorage.setItem("osher-ui-" + key, value); } catch { /* storage may be blocked */ }
}
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
function applyAppearance() {
  if (appearance.value === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = appearance.value;
  const dark = appearance.value === "dark" || (appearance.value === "system" && systemTheme.matches);
  document.querySelector('meta[name="theme-color"]').content = dark ? "#111827" : "#f5f3ed";
}
systemTheme.addEventListener("change", applyAppearance);
function fitViewport() {
  if (!window.visualViewport) return;
  // Keep pinch zoom functional; track the keyboard only at the normal scale.
  const vv = window.visualViewport;
  if (mobile.matches && vv.scale === 1) {
    const writing = document.activeElement === promptBox;
    if (!writing) restViewportHeight = vv.height;
    const shortWhileWriting = writing && (Math.max(window.innerHeight, restViewportHeight) - vv.height > 100 || vv.height < 400);
    document.documentElement.dataset.compactKeyboard = String(shortWhileWriting);
    document.documentElement.style.setProperty("--app-viewport", Math.round(vv.height) + "px");
  } else {
    document.documentElement.dataset.compactKeyboard = "false";
    document.documentElement.style.removeProperty("--app-viewport");
  }
}
window.visualViewport?.addEventListener("resize", fitViewport);
mobile.addEventListener("change", fitViewport);
if (window.visualViewport) {
  promptBox.addEventListener("focus", fitViewport);
  promptBox.addEventListener("blur", () => requestAnimationFrame(fitViewport));
}
fitViewport();
const uiChoices = [
  {id:"glass", attr:"glass", values:["clear","soft","solid"]},
  {id:"text-size", attr:"chatText", values:["default","large","xlarge"]},
  {id:"spacing", attr:"chatSpacing", values:["comfortable","compact"]},
];
const uiToggles = [
  {id:"clock-show", attr:"clock", initial:true},
  {id:"motion", attr:"quietMotion", initial:false},
  {id:"starters-show", attr:"starters", initial:true},
  {id:"enter-send", attr:"enterSend", initial:false, key:"enter-to-send"},
];
const clockFormat = new Intl.DateTimeFormat(undefined, {hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
function updateClock() {
  const clock = byId("app-clock");
  const now = new Date();
  clock.textContent = clockFormat.format(now);
  clock.dateTime = now.toISOString();
}
function updatePreferences(reset = false) {
  const theme = reset ? "" : getPreference("appearance");
  appearance.value = ["light", "dark"].includes(theme) ? theme : "system";
  if (reset) setPreference("appearance", "system");
  applyAppearance();
  uiChoices.forEach(({id, attr, values}) => {
    const saved = reset ? "" : getPreference(id);
    const value = values.includes(saved) ? saved : values[0];
    byId(id).value = value;
    document.documentElement.dataset[attr] = value;
    if (reset) setPreference(id, value);
  });
  uiToggles.forEach(({id, attr, initial, key = id}) => {
    const saved = reset ? null : getPreference(key);
    const on = saved === null ? initial : saved === "true";
    byId(id).checked = on;
    document.documentElement.dataset[attr] = String(on);
    if (reset) setPreference(key, String(on));
  });
  byId("app-clock").hidden = !byId("clock-show").checked;
}
updatePreferences();
updateClock();
setInterval(updateClock, 10000);
appearance.addEventListener("change", () => {
  applyAppearance();
  setPreference("appearance", appearance.value);
});
for (const {id} of uiChoices) {
  byId(id).addEventListener("change", () => {
    setPreference(id, byId(id).value);
    updatePreferences();
  });
}
for (const {id, key = id} of uiToggles) {
  byId(id).addEventListener("change", () => {
    setPreference(key, String(byId(id).checked));
    updatePreferences();
  });
}
byId("reset-preferences").addEventListener("click", () => {
  updatePreferences(true);
  byId("settings-feedback").textContent = "Display preferences reset.";
});
byId("settings").addEventListener("click", () => settings.showModal());
promptBox.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey &&
      !event.altKey && !event.isComposing && event.keyCode !== 229 && enterSend.checked && desktopInput.matches) {
    event.preventDefault();
    byId("composer").requestSubmit();
  }
});
function placeHistory() {
  if (drawer.open) drawer.close();
  if (mobile.matches) {
    drawer.append(panel);
    byId("mobile-menu-slot").append(byId("saved"));
  } else {
    byId("sidebar-slot").append(panel);
    document.querySelector(".workspace").prepend(byId("saved"));
  }
}
mobile.addEventListener("change", placeHistory);
placeHistory();
const modelSelect = byId("model-choice"), modelKind = byId("model-kind");
const modelSelection = {openai:"gpt-5.4-mini", local:""};
let choicesReady = false;
const TAB_LIMIT = 10;
const TAB_STORAGE = "osher-ui-tabs-v1";
let rememberReady = false;
function readTabState() {
  try {
    const raw = sessionStorage.getItem(TAB_STORAGE);
    return raw && raw.length < 1600 ? JSON.parse(raw) : null;
  } catch { return null; }
}
function saveTabState() {
  if (!session || !rememberReady) return;
  const state = {};
  for (const side of localEnabled ? ["openai","local"] : ["openai"]) {
    const space = threads[side];
    state[side] = {selected:space.open.indexOf(space.selected),ids:space.open.map(thread => thread.id)};
  }
  try { sessionStorage.setItem(TAB_STORAGE,JSON.stringify(state)); } catch { /* unavailable */ }
}
function buildTabSet(raw) {
  if (!raw || !Array.isArray(raw.ids)) return tabSet();
  const open = [], seen = new Set();
  let selected;
  for (const [i,id] of raw.ids.slice(0,TAB_LIMIT).entries()) {
    if (id !== null && (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) || seen.has(id))) continue;
    if (id !== null) seen.add(id);
    const thread = {...newThread(),id,unloaded:id !== null};
    open.push(thread);
    if (i === raw.selected) selected = thread;
  }
  return open.length ? {open,selected:selected ?? open[0]} : tabSet();
}
const newThread = () => ({id:null,title:"",messages:[],draft:"",scroll:null});
function tabSet() {
  const first = newThread();
  return {open:[first], selected:first};
}
const threads = {local:tabSet(), openai:tabSet()};
const tabbar = byId("chat-tabbar"), openTabs = byId("chat-tabs");
const encoder = new TextEncoder();
let pendingMessage = null, queuedMessage = null, pendingDelta = "", cloudStream = false, streamAbort = null;
let mode = "openai", localEnabled = false, busy = false, session = false, saved = false, list = [], model = "Local model";
const notices = {
  model_choice: "That model is not available in this workspace. Pick a model and try again.",
  model_invalid: "That local model or action is unavailable.",
  model_unavailable: "The local Ollama service is unavailable.",
  model_protected: "This model is protected because it is configured or kept for rollback.",
  model_installed: "This model is already installed.",
  model_missing: "This local model is no longer installed.",
  model_storage: "Not enough space on the server for this download.",
  model_running: "This model is currently loaded and was not removed.",
  model_busy: "A model operation is already in progress.",
  model_plan_expired: "The confirmation expired. Request the action again.",
  model_operation_failed: "Ollama did not confirm completion. Refresh inventory before trying again.",
  access: "Your private session expired. Refresh and sign in again.",
  origin: "This request did not come from the authorized address.",
  busy: "A request is already running. Try again when it finishes.",
  limit: "The provider reached a request or spending limit.",
  key: "OpenAI is not configured right now.",
  provider: "The model could not answer. No other model was contacted.",
  size: "This message is too long. Try a shorter version.",
  request: "Invalid request. Please try again.",
  capacity: "This chat or workspace has reached its storage limit. Start a new chat or remove one you no longer need.",
  history: "Saved chats are unavailable. Your request was not retried.",
  missing: "This chat is no longer available.",
  paused: "New AI requests are paused in Server mode. Your draft was kept.",
  server_unavailable: "Server controls are unavailable. Nothing was retried.",
  mode_disabled: "Local AI is disabled. No message was sent.",
  tab_limit: "Close a tab before opening another. Saved chats will not be deleted.",
  changed: "This chat changed in another tab. Open it again before sending.",
};
const current = () => threads[mode].selected;
const currentTabs = () => threads[mode].open;
function saveView() {
  current().draft = promptBox.value;
  current().scroll = chat.scrollTop;
}
function showCurrent() {
  promptBox.value = current().draft;
  feedback.textContent = "";
  render();
  if (current().scroll !== null) chat.scrollTop = current().scroll;
  renderSaved();
  updateControls();
  revealActiveTab();
}
function revealActiveTab() {
  const item = openTabs.querySelector(".chat-tab[data-active=true]");
  if (!item) return;
  const left = item.offsetLeft, right = left + item.offsetWidth;
  const now = openTabs.scrollLeft, width = openTabs.clientWidth;
  if (left < now) openTabs.scrollLeft = Math.max(0, left - 3);
  else if (right > now + width) openTabs.scrollLeft = right - width + 3;
}
function activateTab(thread) {
  if (thread === current()) return;
  saveView();
  threads[mode].selected = thread;
  showCurrent();
}
async function loadTab(thread) {
  if (!thread.unloaded) return true;
  try {
    const history = await request("chats/read", {mode,id:thread.id});
    thread.title = history.title;
    thread.messages = history.messages;
    thread.unloaded = false;
    return true;
  } catch (error) {
    if (error.message === notices.missing) {
      removeTab(thread);
      return false;
    }
    throw error;
  }
}
async function loadSelectedTab() {
  // Stale IDs are removed; at most one existing chat is loaded.
  while (session && current().unloaded) {
    if (await loadTab(current())) break;
  }
  if (session) showCurrent();
}
async function chooseTab(thread) {
  if (!session || busy) return;
  if (!thread.unloaded) {
    activateTab(thread);
    return;
  }
  await work(async () => {
    if (await loadTab(thread)) {
      if (thread === current()) showCurrent();
      else activateTab(thread);
    } else {
      await loadSelectedTab();
      feedback.textContent = notices.missing;
    }
  });
}
function removeTab(thread) {
  const tabs = currentTabs(), oldIndex = tabs.indexOf(thread);
  if (oldIndex === -1) return;
  const selected = thread === current();
  tabs.splice(oldIndex,1);
  if (tabs.length === 0) tabs.push(newThread());
  if (selected) {
    threads[mode].selected = tabs[Math.min(oldIndex,tabs.length-1)];
    showCurrent();
  } else {
    renderTabs();
    renderSaved();
    updateControls();
  }
}
function clearSession(preserveTabs = false) {
  rememberReady = false;
  if (!preserveTabs) try { sessionStorage.removeItem(TAB_STORAGE); } catch { /* unavailable */ }
  session = false;
  choicesReady = false;
  byId("model-toolbar").hidden = true;
  streamAbort?.abort();
  streamAbort = null;
  byId("choose-workspace").hidden = true;
  byId("use-models").hidden = true;
  byId("server-model-library").hidden = true;
  clearTimeout(modelPoll);
  if (modelsDialog.open) modelsDialog.close();
  modelCatalog.replaceChildren();
  byId("models-other-list").replaceChildren();
  selectWorkspace(false);
  saved = false;
  pendingMessage = null;
  queuedMessage = null;
  pendingDelta = "";
  threads.local = tabSet();
  threads.openai = tabSet();
  list = [];
  search.value = "";
  savedList.replaceChildren();
  closePanel();
  panel.hidden = true;
  byId("sidebar-slot").hidden = true;
  byId("saved").hidden = true;
  byId("saved").setAttribute("aria-expanded", "false");
  byId("rename-title").value = "";
  promptBox.value = "";
  byId("status").lastChild.textContent = " Sign-in required";
  render();
  updateControls();
}
async function request(path, payload) {
  const options = {credentials: "same-origin", cache: "no-store", redirect: "manual"};
  if (payload !== undefined) Object.assign(options, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload),
  });
  const res = await fetch("./" + path, options);
  if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) {
    clearSession();
    throw Error(notices.access);
  }
  const result = await res.json();
  if (!res.ok) throw Error(notices[result.error] || notices.provider);
  return result;
}
async function streamRequest(payload, onDelta, signal) {
  const res = await fetch("./chats/stream", {
    method:"POST", credentials:"same-origin", cache:"no-store", redirect:"manual", signal,
    headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload),
  });
  if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) {
    clearSession();
    throw Error(notices.access);
  }
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw Error(notices[detail.error] || notices.provider);
  }
  if (!res.body || !res.headers.get("Content-Type")?.includes("application/x-ndjson")) throw Error(notices.provider);
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let lineBuffer = "", total = 0, doneEvent = null;
  try {
    for (;;) {
      const frame = await reader.read();
      if (frame.done) break;
      total += frame.value.byteLength;
      if (total > 250000) throw Error(notices.provider);
      lineBuffer += decoder.decode(frame.value, {stream:true});
      let boundary;
      while ((boundary = lineBuffer.indexOf("\n")) >= 0) {
        const line = lineBuffer.slice(0,boundary);
        lineBuffer = lineBuffer.slice(boundary+1);
        if (!line) continue;
        const event = JSON.parse(line);
        if (typeof event.error === "string") throw Error(notices[event.error] || notices.provider);
        if (typeof event.delta === "string") onDelta(event.delta);
        if (event.done && typeof event.done.id === "string" && typeof event.done.answer === "string") {
          doneEvent = event.done;
          break;
        }
      }
      if (doneEvent) break;
    }
    if (!doneEvent) throw Error(notices.provider);
    return doneEvent;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function showDelta(delta) {
  const shouldFollow = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 95;
  const existing = byId("stream-preview");
  pendingDelta += delta;
  if (!existing) render();
  else existing.textContent = pendingDelta;
  if (shouldFollow) chat.scrollTop = chat.scrollHeight;
}
function errorText(error) {
  return Object.values(notices).includes(error.message)
    ? error.message : "No response. Nothing was retried or sent to another model.";
}
function renderTabs() {
  tabbar.hidden = !session;
  openTabs.replaceChildren();
  if (!session) return;
  saveTabState();
  for (const [index,thread] of currentTabs().entries()) {
    const label = thread.title || (thread.unloaded ? "Saved chat" : "") || (index === 0 ? "New chat" : "New chat " + (index + 1));
    const item = document.createElement("div");
    item.className = "chat-tab";
    if (thread === current()) item.dataset.active = "true";
    const select = document.createElement("button");
    select.type = "button";
    select.className = "chat-tab-select";
    select.setAttribute("aria-pressed", String(thread === current()));
    select.title = label;
    const text = document.createElement("span");
    text.textContent = label;
    text.dir = "auto";
    select.append(text);
    select.addEventListener("click", async () => {
      if (!session || busy) return;
      await chooseTab(thread);
      const active = openTabs.querySelector(".chat-tab-select[aria-pressed=true]");
      active?.focus({preventScroll:true});
      revealActiveTab();
    });
    select.addEventListener("keydown", async (event) => {
      const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!delta || busy) return;
      event.preventDefault();
      const tabs = currentTabs();
      await chooseTab(tabs[(index + delta + tabs.length) % tabs.length]);
      const active = openTabs.querySelector(".chat-tab-select[aria-pressed=true]");
      active?.focus({preventScroll:true});
      revealActiveTab();
    });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "chat-tab-close";
    close.title = "Close tab";
    close.setAttribute("aria-label", "Close tab: " + label);
    close.append(glyph("close"));
    close.addEventListener("click", async () => {
      if (!session || busy) return;
      const draft = thread === current() ? promptBox.value : thread.draft;
      if (draft.trim() && !confirm("Close this tab and discard its unsent draft? Saved messages are kept.")) return;
      removeTab(thread);
      if (current().unloaded) await work(loadSelectedTab);
      openTabs.querySelector(".chat-tab-select[aria-pressed=true]")?.focus({preventScroll:true});
    });
    item.append(select,close);
    openTabs.append(item);
  }
  updateControls();
}
function appendInline(target, text) {
  // The matched payload is still inserted as text; Markdown cannot emit HTML.
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > offset) target.append(document.createTextNode(text.slice(offset,match.index)));
    const literal = match[0][0] === "`";
    const node = document.createElement(literal ? "code" : "strong");
    node.textContent = match[0].slice(literal ? 1 : 2,literal ? -1 : -2);
    target.append(node);
    offset = match.index + match[0].length;
  }
  if (offset < text.length) target.append(document.createTextNode(text.slice(offset)));
}
function tableCells(line) {
  return line.trim().replace(/^\|/,"").replace(/\|$/,"").split(/(?<!\\)\|/g)
    .map(cell => cell.trim().replace(/\\\|/g,"|"));
}
function looksLikeTable(first,second) {
  if (!first?.includes("|") || !second?.includes("|")) return false;
  const head = tableCells(first), separators = tableCells(second);
  return head.length >= 2 && head.length <= 12 && separators.length === head.length &&
    separators.every(cell => /^:?-{3,}:?$/.test(cell));
}
function appendProse(block, content) {
  const lines = content.split("\n");
  const listItem = /^\s*(?:([-*+])|(\d{1,3})[.)])\s+(.+)/;
  const heading = /^(#{1,4})\s+(.+)/;
  const quote = /^\s*> ?(.*)/;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (looksLikeTable(line,lines[i+1])) {
      const columns = tableCells(line), wrap = document.createElement("div");
      wrap.className = "reply-table";
      wrap.tabIndex = 0;
      wrap.setAttribute("role","region");
      wrap.setAttribute("aria-label","Table in response");
      const table = document.createElement("table");
      function tableRow(values,header) {
        const tr = document.createElement("tr");
        columns.forEach((_,j) => {
          const cell = document.createElement(header ? "th" : "td");
          if (header) cell.scope = "col";
          cell.dir = "auto";
          appendInline(cell,values[j] ?? "");
          tr.append(cell);
        });
        return tr;
      }
      const thead = document.createElement("thead"), tbody = document.createElement("tbody");
      thead.append(tableRow(columns,true));
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|") &&
             tableCells(lines[i]).length === columns.length) {
        tbody.append(tableRow(tableCells(lines[i++]),false));
      }
      table.append(thead,tbody);
      wrap.append(table);
      block.append(wrap);
      continue;
    }
    const head = line.match(heading);
    if (head) {
      const h = document.createElement(head[1].length === 1 ? "h2" : "h3");
      h.dir = "auto";
      appendInline(h,head[2]);
      block.append(h);
      i++;
      continue;
    }
    if (quote.test(line)) {
      const quoted = document.createElement("blockquote"), text = [];
      quoted.dir = "auto";
      while (i < lines.length && quote.test(lines[i])) text.push(lines[i++].match(quote)[1]);
      appendInline(quoted,text.join("\n"));
      block.append(quoted);
      continue;
    }
    const item = line.match(listItem);
    if (item) {
      const ordered = !!item[2], list = document.createElement(ordered ? "ol" : "ul");
      if (ordered) list.start = Number(item[2]);
      while (i < lines.length) {
        const next = lines[i].match(listItem);
        if (!next || !!next[2] !== ordered) break;
        const li = document.createElement("li");
        li.dir = "auto";
        appendInline(li,next[3]);
        list.append(li);
        i++;
      }
      block.append(list);
      continue;
    }
    const text = document.createElement("p"), paragraph = [lines[i++]];
    text.dir = "auto";
    while (i < lines.length && lines[i].trim() && !heading.test(lines[i]) && !quote.test(lines[i]) &&
           !listItem.test(lines[i]) && !looksLikeTable(lines[i],lines[i+1])) paragraph.push(lines[i++]);
    appendInline(text,paragraph.join("\n"));
    block.append(text);
  }
}
function appendReplyText(block, content) {
  // Only a narrow, text-only subset. Provider text is never inserted as HTML.
  const tokens = [];
  let prose = [], code = null;
  function pushProse() {
    if (prose.length) tokens.push({kind:"text",content:prose.join("\n")});
    prose = [];
  }
  for (const line of content.split(/\r?\n/)) {
    if (code) {
      if (/^\s*```\s*$/.test(line)) {
        tokens.push({kind:"code",language:code.language,content:code.lines.join("\n")});
        code = null;
      } else {
        code.lines.push(line);
      }
    } else {
      const fence = line.match(/^\s*```([A-Za-z0-9_+.#-]{0,24})\s*$/);
      if (fence) {
        pushProse();
        code = {language:fence[1],lines:[]};
      } else {
        prose.push(line);
      }
    }
  }
  if (code) tokens.push({kind:"code",language:code.language,content:code.lines.join("\n")});
  pushProse();
  for (const token of tokens) {
    if (token.kind === "text") {
      appendProse(block,token.content);
      continue;
    }
    const figure = document.createElement("figure");
    figure.className = "reply-code";
    const caption = document.createElement("figcaption");
    const language = document.createElement("span");
    language.textContent = token.language || "Code";
    caption.append(language);
    if (navigator.clipboard) {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "glyph-button";
      copy.title = "Copy code";
      copy.setAttribute("aria-label", "Copy code");
      copy.append(glyph("copy"));
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(token.content);
          copy.replaceChildren(glyph("check"));
          feedback.textContent = "Code copied.";
        } catch {
          feedback.textContent = "Copy unavailable.";
        }
      });
      caption.append(copy);
    }
    const pre = document.createElement("pre");
    const text = document.createElement("code");
    text.textContent = token.content;
    pre.append(text);
    figure.append(caption,pre);
    block.append(figure);
  }
}
function render() {
  renderTabs();
  const thread = current();
  chat.replaceChildren();
  const waiting = pendingMessage !== null;
  const blank = !thread.messages.length && !waiting;
  chat.classList.toggle("is-empty", blank);
  if (blank) chat.append(empty);
  const messages = waiting ? [...thread.messages, {role:"user",content:pendingMessage}] : thread.messages;
  for (const msg of messages) {
    const block = document.createElement("article");
    block.className = msg.role === "user" ? "msg mine" : "msg";
    const name = document.createElement("strong");
    name.textContent = msg.role === "user" ? "You" : mode === "local" ? "Local assistant" : "Osher AI · Cloud";
    block.append(name);
    if (msg.role === "assistant") {
      appendReplyText(block, msg.content);
    } else {
      const text = document.createElement("p");
      text.dir = "auto";
      text.textContent = msg.content;
      block.append(text);
    }
    if (msg.role === "assistant" && navigator.clipboard) {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "copy glyph-button";
      const copyLabel = (label, icon) => {
        copy.replaceChildren(glyph(icon));
        copy.setAttribute("aria-label", label);
        copy.title = label;
      };
      copyLabel("Copy response", "copy");
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(msg.content);
          copyLabel("Copied", "check");
          feedback.textContent = "Copied.";
        } catch { feedback.textContent = "Copy unavailable."; }
      });
      block.append(copy);
    }
    chat.append(block);
  }
  if (waiting && pendingDelta) {
    const stream = document.createElement("article");
    stream.className = "msg stream-message";
    stream.setAttribute("aria-live","off");
    const name = document.createElement("strong");
    name.textContent = "Osher AI";
    const text = document.createElement("p");
    text.id = "stream-preview";
    text.dir = "auto";
    text.textContent = pendingDelta;
    stream.append(name,text);
    chat.append(stream);
  } else if (waiting) {
    const typing = document.createElement("div");
    typing.className = "typing-indicator";
    typing.setAttribute("role", "status");
    const label = document.createElement("span");
    label.className = "sr-only";
    label.textContent = "Assistant is typing.";
    typing.append(label);
    for (let i = 0; i < 3; i++) {
      const dot = document.createElement("span");
      dot.className = "typing-dot";
      dot.setAttribute("aria-hidden", "true");
      typing.append(dot);
    }
    chat.append(typing);
  }
  if (queuedMessage !== null) {
    const queued = document.createElement("article");
    queued.className = "msg mine queued-message";
    const tag = document.createElement("strong");
    tag.textContent = "Queued";
    const text = document.createElement("p");
    text.dir = "auto";
    text.textContent = queuedMessage;
    queued.append(tag,text);
    chat.append(queued);
  }
  byId("chat-actions").hidden = !(session && saved && thread.id);
  byId("chat-title").textContent = thread.title;
  byId("rename-form").hidden = true;
  byId("rename-title").value = "";
  chat.scrollTop = chat.scrollHeight;
}
function updateControls() {
  const blocked = !session || busy;
  for (const button of [byId("reset"), byId("new-saved"), byId("add-chat-tab"),
    byId("rename"), byId("delete"), byId("export"), ...savedList.querySelectorAll("button"), ...openTabs.querySelectorAll("button")]) {
    button.disabled = blocked;
  }
  modelSelect.disabled = blocked || !choicesReady || !modelSelect.options?.length;
  renderModelChoiceLabel();
  const canCompose = session && (!choicesReady || !!modelSelect.value) && !current().unloaded && (!busy || (pendingMessage !== null && queuedMessage === null));
  send.disabled = !canCompose;
  promptBox.readOnly = !canCompose;
  const stop = byId("stop-waiting");
  stop.hidden = !session || streamAbort === null;
  stop.disabled = streamAbort?.signal.aborted === true;
}
async function work(action, target = feedback) {
  if (!session || busy) return;
  busy = true;
  updateControls();
  try { await action(); }
  catch (error) { target.textContent = errorText(error); }
  finally { busy = false; updateControls(); }
}
function renderSaved() {
  savedList.replaceChildren();
  const query = search.value.trim().toLocaleLowerCase();
  const filtered = list.filter(({title}) => title.toLocaleLowerCase().includes(query));
  if (!filtered.length && session) {
    historyFeedback.textContent = query ? "No matching chat titles." : "No saved chats in this mode.";
  } else {
    historyFeedback.textContent = "";
  }
  for (const item of filtered) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "saved-chat";
    if (item.id === current().id) button.setAttribute("aria-current", "true");
    const title = document.createElement("span");
    title.dir = "auto";
    title.textContent = item.title;
    const date = document.createElement("small");
    date.textContent = new Date(item.updated).toLocaleString();
    button.append(title, date);
    button.disabled = busy;
    button.addEventListener("click", async () => {
      if (!session || busy) return;
      const existing = currentTabs().find((thread) => thread.id === item.id);
      if (existing) {
        await chooseTab(existing);
        if (drawer.open) closePanel();
        return;
      }
      work(async () => {
        const replaceInitial = currentTabs().length === 1 && !current().id &&
          !current().messages.length && !promptBox.value.trim();
        if (!replaceInitial && currentTabs().length >= TAB_LIMIT) throw Error(notices.tab_limit);
        const loaded = {...newThread(), ...await request("chats/read", {mode,id:item.id})};
        if (replaceInitial) {
          threads[mode].open[0] = loaded;
          threads[mode].selected = loaded;
          showCurrent();
        } else {
          currentTabs().push(loaded);
          activateTab(loaded);
        }
        if (drawer.open) closePanel();
      }, historyFeedback);
    });
    const more = document.createElement("button");
    more.type = "button";
    more.className = "glyph-button saved-more";
    more.setAttribute("aria-label", "Actions for " + item.title);
    more.setAttribute("aria-expanded", "false");
    more.disabled = busy;
    more.append(glyph("more"));
    const actions = document.createElement("div");
    actions.className = "saved-actions";
    actions.hidden = true;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "saved-delete";
    remove.disabled = busy;
    remove.append(glyph("delete"), document.createTextNode("Delete chat"));
    actions.append(remove);
    function hideActions() {
      actions.hidden = true;
      more.setAttribute("aria-expanded", "false");
    }
    more.addEventListener("click", () => {
      const open = actions.hidden;
      closeSavedActions();
      if (open) {
        actions.hidden = false;
        more.setAttribute("aria-expanded", "true");
        remove.focus();
      }
    });
    actions.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      hideActions();
      more.focus();
    });
    remove.addEventListener("click", () => {
      if (!confirm("Delete this saved chat? This cannot be undone.")) return;
      work(async () => {
        await request("chats/delete", {mode, id:item.id});
        const tab = currentTabs().find((thread) => thread.id === item.id);
        if (tab) removeTab(tab);
        await updateSaved();
        if (current().unloaded) await loadSelectedTab();
        historyFeedback.textContent = "Chat deleted.";
        byId("new-saved").focus();
      }, historyFeedback);
    });
    li.className = "saved-row";
    li.append(button,more,actions);
    savedList.append(li);
  }
}
function closeSavedActions() {
  savedList.querySelectorAll(".saved-actions:not([hidden])").forEach((panel) => {
    panel.hidden = true;
    panel.previousElementSibling.setAttribute("aria-expanded", "false");
  });
}
document.addEventListener("click", (event) => {
  if (!event.target.closest(".saved-more, .saved-actions")) closeSavedActions();
});
async function updateSaved() {
  if (!saved) return;
  list = (await request("chats/list", {mode})).chats;
  const titles = new Map(list.map(({id,title}) => [id,title]));
  for (const thread of currentTabs()) {
    if (thread.unloaded && titles.has(thread.id)) thread.title = titles.get(thread.id);
  }
  renderSaved();
  renderTabs();
}
function closePanel() {
  closeSavedActions();
  if (drawer.open) drawer.close();
  byId("saved").setAttribute("aria-expanded", "false");
}
drawer.addEventListener("close", () => byId("saved").setAttribute("aria-expanded", "false"));
function changeMode(value) {
  if (!session || busy || mode === value || (value === "local" && !localEnabled)) return;
  saveView();
  mode = value;
  byId("history-mode").textContent = mode === "local" ? "Local chats" : "OpenAI chats";
  promptBox.value = "";
  search.value = "";
  list = [];
  renderSaved();
  modelKind.textContent = mode === "local" ? "Local" : "Cloud";
  byId("privacy").textContent = mode === "local" ? "Messages stay on your server." : "OsherAI receives what you send.";
  note.textContent = mode === "local" ? "Local · Messages stay on your server."
    : "Cloud · Sending shares your message and a short context from this cloud chat with OpenAI.";
  showCurrent();
  work(async () => { await updateSaved(); await loadSelectedTab(); }, historyFeedback);
}
function startNew() {
  if (!session || busy) return;
  if (currentTabs().length >= TAB_LIMIT) {
    (drawer.open ? historyFeedback : feedback).textContent = notices.tab_limit;
    return;
  }
  const thread = newThread();
  currentTabs().push(thread);
  activateTab(thread);
  closePanel();
  if (!mobile.matches && desktopInput.matches) promptBox.focus();
  else {
    promptBox.blur();
    revealActiveTab();
  }
}
function renderModelChoiceLabel() {
  const selected = modelSelect.selectedOptions?.[0];
  byId("model-choice-label").textContent = selected?.dataset.shortLabel || selected?.textContent || "Select model";
}
function resetModelChoices() {
  const group = document.createElement("optgroup");
  group.label = "Cloud";
  const option = document.createElement("option");
  option.value = "openai:gpt-5.4-mini";
  option.textContent = "GPT-5.4 mini";
  group.append(option);
  modelSelect.replaceChildren(group);
  modelSelect.value = option.value;
}
async function refreshChoices() {
  if (!session || !saved) return;
  try {
    const result = await request("models/choices",{});
    if (!session) return;
    const groups = [];
    for (const [side,label,rows] of [["openai","Cloud",result.cloud],["local","Local",result.local]]) {
      if (!Array.isArray(rows) || (side === "local" && !localEnabled)) continue;
      const entries = rows.filter(row => typeof row?.id === "string" && typeof row.label === "string");
      if (!entries.length) continue;
      const group = document.createElement("optgroup");
      group.label = label;
      for (const row of entries) {
        const option = document.createElement("option");
        option.value = side + ":" + row.id;
        option.dataset.shortLabel = row.label;
        option.textContent = row.label + (side === "local" ? " · " + row.id : "");
        group.append(option);
      }
      groups.push(group);
    }
    if (Array.isArray(result.cloud) && Array.isArray(result.local)) {
      modelSelect.replaceChildren(...groups);
      modelSelect.value = mode + ":" + modelSelection[mode];
      if (!modelSelect.value) {
        // Require a fresh choice; never substitute another model or provider.
        feedback.textContent = groups.length ? notices.model_choice : "No models are available. Check the model library and try again.";
      } else if (feedback.textContent === notices.model_choice ||
                 feedback.textContent === "No models are available. Check the model library and try again.") {
        feedback.textContent = "";
      }
    }
  } catch {
    // Keep the last verified choices, or the built-in cloud default.
  } finally {
    if (session) {
      choicesReady = true;
      updateControls();
    }
  }
}
modelSelect.addEventListener("change", () => {
  const colon = modelSelect.value.indexOf(":");
  if (!session || busy || colon < 0) return;
  const side = modelSelect.value.slice(0,colon), choice = modelSelect.value.slice(colon+1);
  if (!["local","openai"].includes(side) || (side === "local" && !localEnabled) || !choice) return;
  modelSelection[side] = choice;
  if (feedback.textContent === notices.model_choice) feedback.textContent = "";
  if (mode !== side) changeMode(side);
  else updateControls();
});
empty.querySelectorAll("[data-prompt]").forEach((button) => button.addEventListener("click", () => {
  if (busy || !session) return;
  promptBox.value = button.dataset.prompt;
  promptBox.focus();
}));
byId("reset").addEventListener("click", startNew);
byId("add-chat-tab").addEventListener("click", startNew);
byId("new-saved").addEventListener("click", startNew);
byId("saved").addEventListener("click", () => {
  if (!saved || !mobile.matches || drawer.open) return;
  drawer.showModal();
  byId("saved").setAttribute("aria-expanded", "true");
  byId("close-history").focus();
  work(updateSaved, historyFeedback);
});
byId("close-history").addEventListener("click", closePanel);
drawer.addEventListener("click", (event) => { if (event.target === drawer) closePanel(); });
search.addEventListener("input", renderSaved);
byId("rename").addEventListener("click", () => {
  byId("rename-form").hidden = false;
  byId("rename-title").value = current().title;
  byId("rename-title").focus();
});
byId("cancel-rename").addEventListener("click", () => {
  byId("rename-form").hidden = true;
  byId("rename-title").value = "";
  byId("rename").focus();
});
byId("rename-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const title = byId("rename-title").value.trim();
  if (!title) return;
  work(async () => {
    await request("chats/rename", {mode, id:current().id, title});
    current().title = title;
    render();
    await updateSaved();
    feedback.textContent = "Chat renamed.";
  });
});
byId("delete").addEventListener("click", () => {
  if (!confirm("Delete this saved chat? This cannot be undone.")) return;
  work(async () => {
    await request("chats/delete", {mode, id:current().id});
    removeTab(current());
    await updateSaved();
    if (current().unloaded) await loadSelectedTab();
    feedback.textContent = "Chat deleted.";
  });
});
byId("export").addEventListener("click", () => work(async () => {
  const thread = await request("chats/read", {mode, id:current().id});
  const content = [thread.title, mode === "local" ? "Mode: Local" : "Mode: OpenAI",
    ...thread.messages.map(({role, content}) => (role === "user" ? "You" : "Assistant") + ":\n" + content)].join("\n\n");
  const url = URL.createObjectURL(new Blob([content], {type:"text/plain;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "osher-ai-chat.txt";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}));
byId("stop-waiting").addEventListener("click", () => {
  if (!session || !streamAbort || streamAbort.signal.aborted) return;
  streamAbort.abort();
  updateControls();
});
byId("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const content = promptBox.value.trim();
  if (!content || !session || current().unloaded || (choicesReady && !modelSelect.value)) return;
  if (encoder.encode(content).length > 3500) { feedback.textContent = notices.size; return; }
  if (busy) {
    if (pendingMessage === null || queuedMessage !== null) return;
    queuedMessage = content;
    promptBox.value = "";
    render();
    return;
  }
  work(async () => {
    feedback.textContent = "";
    const thread = current();
    let stopped = false;
    pendingMessage = content;
    pendingDelta = "";
    promptBox.value = "";
    render();
    try {
      while (pendingMessage !== null && session) {
        const message = pendingMessage;
        let result;
        if (saved) {
          const payload = {mode, id:thread.id, message};
          if (choicesReady && modelSelection[mode]) payload.model = modelSelection[mode];
          if (cloudStream && mode === "openai") {
            if (typeof AbortController === "function") {
              streamAbort = new AbortController();
              updateControls();
            }
            try {
              result = await streamRequest(payload, showDelta, streamAbort?.signal);
            } catch (error) {
              if (streamAbort?.signal.aborted && session) stopped = true;
              throw error;
            } finally {
              streamAbort = null;
              updateControls();
            }
          } else result = await request("chats/send", payload);
          thread.id = result.id;
        } else {
          const pending = {role:"user", content:message};
          const messages = [4,2,0].map((count) => [...(count ? thread.messages.slice(-count) : []),pending])
            .find((batch) => batch.reduce((n, msg) => n + encoder.encode(msg.content).length, 0) <= 3500);
          result = await request("chat", {mode,messages});
        }
        thread.messages.push({role:"user",content:message},{role:"assistant",content:result.answer});
        if (!thread.title) thread.title = Array.from(message.replace(/\s+/g," ")).slice(0,80).join("");
        pendingMessage = queuedMessage;
        queuedMessage = null;
        pendingDelta = "";
        render();
      }
    } catch (error) {
      if (session) {
        promptBox.value = [pendingMessage,queuedMessage,promptBox.value].filter(Boolean).join("\n\n");
      }
      if (!stopped) throw error;
    } finally {
      pendingMessage = queuedMessage = null;
      pendingDelta = "";
      if (session) render();
    }
    if (stopped) {
      feedback.textContent = "Stopped waiting. The request may have already completed. Check your chat before resending the restored draft.";
      try { await updateSaved(); } catch { /* keep stop feedback */ }
    } else {
      await updateSaved();
    }
  });
});
let serverMode = false, serverPaused = null, serverBusy = false, serverSnapshot = null;
const workspacePicker = byId("workspace-picker");
function selectWorkspace(server) {
  if (server && (!session || byId("choose-workspace").hidden)) return;
  serverMode = server;
  document.documentElement.dataset.workspace = server ? "server" : "chat";
  byId("chat-workspace").hidden = server;
  byId("server-workspace").hidden = !server;
  byId("reset").hidden = server;
  byId("use-chat").setAttribute("aria-pressed", String(!server));
  byId("use-server").setAttribute("aria-pressed", String(server));
  if (workspacePicker.open) workspacePicker.close();
  closePanel();
  if (server) {
    byId("server-heading").focus({preventScroll:true});
    loadServer("server/status", {});
  } else {
    serverPaused = null;
    serverSnapshot = null;
    byId("server-snapshot").disabled = true;
    byId("server-export").disabled = true;
    byId("server-feedback").textContent = "";
  }
}
async function loadServer(path, payload) {
  if (!session || !serverMode || serverBusy) return;
  const refresh = byId("server-refresh"), control = byId("server-pause"), result = byId("server-feedback");
  const snapshot = byId("server-snapshot"), exportButton = byId("server-export");
  serverBusy = true;
  refresh.disabled = control.disabled = snapshot.disabled = exportButton.disabled = true;
  result.textContent = "";
  try {
    const info = await request(path, payload);
    if (!session || !serverMode) return;
    if (typeof info.paused !== "boolean" || typeof info.active_request !== "boolean" ||
        !Number.isFinite(info.uptime_seconds) || !Number.isFinite(info.state_free_mib)) throw Error(notices.server_unavailable);
    serverPaused = info.paused;
    serverSnapshot = {...info, readAt:Date.now()};
    byId("ops-admission").textContent = info.paused ? "Paused" : "Allowed";
    byId("ops-request").textContent = info.active_request ? "Yes" : "No";
    byId("ops-uptime").textContent = info.uptime_seconds < 60 ? "Under 1 min" : Math.floor(info.uptime_seconds / 60) + " min";
    byId("ops-storage").textContent = (info.state_free_mib / 1024).toFixed(1) + " GiB";
    byId("ops-load").textContent = Number.isFinite(info.host_load_1m) ? info.host_load_1m.toFixed(1) +
      (Number.isFinite(info.host_logical_cpus) ? " / " + info.host_logical_cpus + " CPUs" : "") : "Unavailable";
    byId("ops-memory").textContent = Number.isFinite(info.host_memory_available_mib) && Number.isFinite(info.host_memory_total_mib)
      ? (info.host_memory_available_mib / 1024).toFixed(1) + " / " + (info.host_memory_total_mib / 1024).toFixed(1) + " GiB"
      : "Unavailable";
    control.textContent = info.paused ? "Resume new requests" : "Pause new requests";
    if (path === "server/admission") result.textContent = info.paused ? "New requests paused." : "New requests resumed.";
  } catch (error) {
    serverPaused = null;
    serverSnapshot = null;
    if (serverMode) result.textContent = errorText(error);
  } finally {
    serverBusy = false;
    refresh.disabled = false;
    control.disabled = serverPaused === null;
    snapshot.disabled = exportButton.disabled = serverSnapshot === null;
  }
}
byId("server-export").addEventListener("click", () => {
  if (!session || !serverMode || !serverSnapshot || serverBusy) return;
  const snap = serverSnapshot;
  const report = {
    captured_at: new Date(snap.readAt).toISOString(),
    cloud_admission: snap.paused ? "paused" : "allowed",
    request_running: snap.active_request,
    app_uptime_seconds: snap.uptime_seconds,
    chat_storage_free_mib: snap.state_free_mib,
    host_load_1m: snap.host_load_1m ?? null,
    host_logical_cpus: snap.host_logical_cpus ?? null,
    host_memory_available_mib: snap.host_memory_available_mib ?? null,
    host_memory_total_mib: snap.host_memory_total_mib ?? null,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)], {type:"application/json"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "osher-ai-status.json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url),1000);
});
byId("server-snapshot").addEventListener("click", () => {
  if (!session || !serverMode || !serverSnapshot || busy) return;
  const snap = serverSnapshot;
  if (Date.now() - snap.readAt > 120000) {
    byId("server-feedback").textContent = "Refresh to get a current snapshot.";
    return;
  }
  if (currentTabs().length >= TAB_LIMIT) {
    byId("server-feedback").textContent = notices.tab_limit;
    return;
  }
  const thread = newThread();
  thread.draft = [
    "Explain this Osher AI snapshot. Separate what we know from what needs checking, and suggest read-only next steps. No action should be taken.",
    "New AI requests: " + (snap.paused ? "Paused" : "Allowed"),
    "Request in progress: " + (snap.active_request ? "Yes" : "No"),
    "Osher AI uptime: " + Math.floor(snap.uptime_seconds / 60) + " minutes",
    "Storage available for chat state: " + (snap.state_free_mib / 1024).toFixed(1) + " GiB",
    "Host load (1 minute): " + (snap.host_load_1m ?? "Unavailable"),
    "Host logical CPUs: " + (snap.host_logical_cpus ?? "Unavailable"),
    "Host available memory: " + (snap.host_memory_available_mib ?? "Unavailable") + " MiB",
    "This snapshot describes the app and host resources, but does not test provider health.",
  ].join("\n");
  selectWorkspace(false);
  currentTabs().push(thread);
  activateTab(thread);
});
byId("choose-workspace").addEventListener("click", () => workspacePicker.showModal());
byId("starter-server").addEventListener("click", () => selectWorkspace(true));
byId("starter-history").addEventListener("click", () => {
  if (!saved || !session) return;
  if (mobile.matches && !drawer.open) byId("saved").click();
  search.focus();
});
byId("use-chat").addEventListener("click", () => selectWorkspace(false));
byId("use-server").addEventListener("click", () => selectWorkspace(true));
byId("server-refresh").addEventListener("click", () => loadServer("server/status", {}));
byId("server-pause").addEventListener("click", () => {
  if (serverPaused === null || serverBusy) return;
  const paused = !serverPaused;
  if (confirm(paused ? "Pause new AI requests? In-progress replies can finish." : "Resume new AI requests?")) {
    loadServer("server/admission", {paused});
  }
});
const modelsDialog = byId("models-dialog"), modelCatalog = byId("models-catalog");
let modelPoll, modelBusy = false;
function openModels() {
  if (!session || byId("use-models").hidden) return;
  if (workspacePicker.open) workspacePicker.close();
  modelsDialog.showModal();
  refreshModels();
}
function modelSize(size) {
  return Number.isFinite(size) ? (size/1e9).toFixed(1) + " GB" : "Size unavailable";
}
function scheduleModelPoll() {
  clearTimeout(modelPoll);
  if (modelsDialog.open) modelPoll = setTimeout(refreshModels,2200);
}
async function changeModelInventory(action, row) {
  if (!session || modelBusy) return;
  const verb = action === "install" ? "Install" : "Remove";
  const note = action === "install" ? " The download may use about " + row.estimated_mb + " MB." : " This removes the local model, not any saved chats.";
  modelBusy = true;
  byId("models-feedback").textContent = "";
  try {
    const plan = await request("models/plan",{action,tag:row.tag});
    if (!modelsDialog.open || plan.tag !== row.tag || plan.action !== action || typeof plan.token !== "string") return;
    if (!confirm(verb + " " + plan.tag + "?" + note)) return;
    await request("models/approve",{token:plan.token});
    byId("models-feedback").textContent = action === "install" ? "Download started." : "Removal started.";
  } catch (error) {
    byId("models-feedback").textContent = errorText(error);
  } finally {
    modelBusy = false;
    if (modelsDialog.open) refreshModels();
  }
}
function modelRow(row, blocked) {
  const li = document.createElement("li");
  const content = document.createElement("div");
  const title = document.createElement("strong"), detail = document.createElement("small"), status = document.createElement("small");
  title.textContent = row.title;
  detail.textContent = row.note;
  status.textContent = row.installed === null ? "Inventory unavailable" : row.installed ?
    ("Installed · " + modelSize(row.size) + (row.protected ? " · Protected" : "")) : ("Download · ~" + row.estimated_mb + " MB");
  content.append(title,detail,status);
  li.append(content);
  if (row.installed !== null) {
    const button = document.createElement("button"), action = row.installed ? "remove" : "install";
    button.type = "button";
    button.textContent = action === "install" ? "Install" : "Remove";
    button.setAttribute("aria-label",button.textContent + " " + row.title);
    button.disabled = blocked || (row.installed && row.protected);
    button.addEventListener("click", () => changeModelInventory(action,row));
    li.append(button);
  }
  return li;
}
async function refreshModels() {
  if (!session || !modelsDialog.open || modelBusy) return;
  clearTimeout(modelPoll);
  modelBusy = true;
  byId("models-refresh").disabled = true;
  try {
    const result = await request("models/status",{});
    if (!modelsDialog.open || !session) return;
    const success = result.available === true;
    byId("models-state").textContent = success ? "Ollama connected" : "Ollama unavailable";
    byId("models-other").hidden = !success || !result.others?.length;
    const otherList = byId("models-other-list");
    otherList.replaceChildren();
    for (const model of (result.others ?? [])) {
      const row = document.createElement("li");
      row.textContent = model.tag + " · " + modelSize(model.size);
      otherList.append(row);
    }
    const action = result.job, active = action?.state === "running";
    modelCatalog.replaceChildren(...result.catalog.map(row => modelRow(row,active || !success)));
    byId("models-job").hidden = !action;
    if (action) {
      const desc = {checking:"Checking model",downloading:"Downloading",verifying:"Verifying files",removing:"Removing",complete:"Completed",failed:"Not completed"};
      byId("models-progress-text").textContent = (desc[action.stage] || "Working") + " · " + action.tag +
        (action.error ? " · " + (notices[action.error] || notices.model_operation_failed) : "");
      const progress = byId("models-progress");
      progress.hidden = !active;
      if (Number.isFinite(action.layer_percent)) progress.value = action.layer_percent;
      else progress.removeAttribute("value");
    }
    if (active) scheduleModelPoll();
  } catch (error) {
    if (modelsDialog.open) byId("models-feedback").textContent = errorText(error);
  } finally {
    modelBusy = false;
    byId("models-refresh").disabled = false;
  }
}
byId("use-models").addEventListener("click", openModels);
byId("server-model-library").addEventListener("click", openModels);
byId("models-refresh").addEventListener("click",refreshModels);
modelsDialog.addEventListener("close", () => { clearTimeout(modelPoll); refreshChoices(); });

updateControls();
request("status").then((cfg) => {
  if (typeof cfg.demo !== "boolean" || typeof cfg.history !== "boolean") throw Error(notices.access);
  session = true;
  cloudStream = cfg.cloud_stream === true && typeof TextDecoder === "function";
  byId("choose-workspace").hidden = cfg.server_controls !== true;
  byId("use-models").hidden = cfg.model_library !== true;
  byId("server-model-library").hidden = cfg.model_library !== true;
  byId("starter-server").hidden = cfg.server_controls !== true;
  byId("starter-history").hidden = cfg.history !== true;
  localEnabled = cfg.local_enabled === true;
  model = cfg.local_model ?? "Local model";
  modelSelection.local = cfg.local_model ?? "";
  byId("model-toolbar").hidden = cfg.history !== true;
  resetModelChoices();
  if (localEnabled) {
    byId("settings-privacy").textContent = "Switching to OpenAI never transfers local chats.";
    byId("settings-model").textContent = "Local model: " + model;
  }
  saved = cfg.history;
  if (saved) refreshChoices();
  const layout = readTabState();
  if (layout) {
    threads.openai = buildTabSet(layout.openai);
    if (localEnabled) threads.local = buildTabSet(layout.local);
  }
  panel.hidden = !saved;
  byId("sidebar-slot").hidden = !saved;
  byId("saved").hidden = !saved;
  byId("privacy").textContent = saved
    ? "OsherAI receives what you send."
    : "History is not saved on this server.";
  if (cfg.demo) { byId("status").classList.add("demo"); byId("status").lastChild.textContent = " Preview only"; }
  updateControls();
  render();
  return work(async () => {
    try {
      await updateSaved();
      await loadSelectedTab();
    } finally {
      rememberReady = session;
      if (session) renderTabs();
    }
  }, historyFeedback);
}).catch((error) => {
  clearSession();
  feedback.textContent = errorText(error);
});
window.addEventListener("pagehide", () => { saveTabState(); clearSession(true); });
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
