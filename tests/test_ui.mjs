import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = readFileSync(root + "web/js/empty_latent_image_plus.js", "utf8");
const defaultFormat = "SDXL / SD1.5 (4ch)";
const manual = "Flux.2 / MOSS-Image (128ch)";
const clone = (v) => JSON.parse(JSON.stringify(v));
let extension;
const app = { configuringGraph: false, registerExtension: (value) => { extension = value; } };
const requests = [];
const alerts = [];
let failure = null;
let fetchOverride = null;
let presets = { portrait: { width: 1024, height: 1344, batch_size: 1 } };
const context = vm.createContext({
  app,
  alert: (message) => alerts.push(message),
  api: { async fetchApi(path, options) {
    if (fetchOverride) return fetchOverride(path, options);
    if (failure) return { ok: false, json: async () => ({ ok: false, error: failure }) };
    if (options) {
      const body = JSON.parse(options.body);
      requests.push({ path, body });
      if (path.endsWith("/save")) presets[body.name] = { width: body.width, height: body.height, batch_size: body.batch_size };
      if (path.endsWith("/delete")) delete presets[body.name];
    }
    return { ok: true, json: async () => options ? { ok: true, presets: clone(presets) } : clone(presets) };
  } },
});
vm.runInContext(source.replace(/^import .* from .*;\r?\n/gm, ""), context);

class Node {
  constructor(modern = false) {
    this.modern = modern;
    this.comfyClass = "EmptyLatentImagePlus";
    this.inputs = [{ name: "model", type: "MODEL", link: null }];
    this.properties = {};
    this.widgets = [];
    this.size = [340, 200];
    this.addWidget("number", "width", 512, () => {});
    this.addWidget("number", "height", 512, () => {});
    this.addWidget("number", "batch_size", 1, () => {});
    this.addWidget("combo", "latent_type", defaultFormat, () => {});
    extension.nodeCreated(this);
  }
  addInput(name, type) { this.inputs.push({ name, type, link: null }); }
  addWidget(type, name, value, callback, options = {}) {
    const widget = { type, name, value, callback, options, computeSize: () => [0, 20] };
    if (this.modern) {
      // ComfyUI BaseWidget's legacy visibility shim: hidden writes made while
      // type='hidden' do not clear rawOptions.hidden. Restoring the type
      // reapplies that saved flag. This reproduced the real expand failure.
      let rawHidden = false;
      let hidden = false;
      let widgetType = type;
      Object.defineProperties(widget, {
        label: { configurable: true, writable: true, value: undefined },
        hidden: { configurable: true, get: () => hidden, set: (v) => {
          hidden = !!v;
          if (widgetType !== "hidden") rawHidden = !!v;
        } },
        type: { configurable: true, get: () => widgetType, set: (v) => {
          const wasHidden = widgetType === "hidden";
          widgetType = v;
          if (v === "hidden") hidden = true;
          else if (wasHidden) hidden = rawHidden;
        } },
      });
    }
    this.widgets.push(widget);
    return widget;
  }
  computeSize() { return [340, this.widgets.reduce((height, widget) => this.modern && widget.hidden ? height : height + (widget.computeSize?.()[1] ?? 20) + 4, 40)]; }
  setSize(size) { this.size = size; }
  setDirtyCanvas() {}
  widget(name) { return this.widgets.find((w) => w.name === name || w.__elipName === name); }
  choose(value) { const w = this.widget("latent_type"); w.value = value; w.callback(value); }
  connect(link = 42) {
    const i = this.inputs.findIndex((input) => input.name === "model");
    this.inputs[i].link = link;
    this.onConnectionsChange(1, i, link != null);
  }
  configure(data) {
    this.properties = clone(data.properties || {});
    this.inputs = clone(data.inputs || []);
    (data.widgets_values || []).forEach((value, i) => { if (this.widgets[i]) this.widgets[i].value = value; });
    this.onConfigure(data);
  }
  serialize() {
    const data = { type: this.comfyClass, inputs: clone(this.inputs), properties: clone(this.properties),
                   widgets_values: this.widgets.map((w) => w.value) };
    this.onSerialize(data);
    return clone(data);
  }
}

function legacy() {
  return { id: 82, type: "EmptyLatentImagePlus",
    inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 100 },
             { name: "height", type: "INT", widget: { name: "height" }, link: null },
             { name: "batch_size", type: "INT", widget: { name: "batch_size" }, link: null }],
    widgets_values: [896, 1152, 1, true, null, "896x1152", "896x1152", null, null, null, null, "8", true, true, "896 x 1152 | 7:9 | 1.03 MP"],
    properties: { empty_latent_image_plus: { selected: "896x1152", userPresetOpen: true, advancedOpen: true } },
    outputs: [{ name: "LATENT", type: "LATENT", links: [125] }] };
}

test("new node keeps standard default; model connection auto and disconnect restores manual", () => {
  const node = new Node();
  assert.equal(node.widget("latent_type").value, defaultFormat);
  node.choose(manual);
  node.connect();
  assert.equal(node.widget("latent_type").value, "Auto");
  assert.equal(node.widget("latent_type").disabled, true);
  node.connect(null);
  assert.equal(node.widget("latent_type").value, manual);
  assert.equal(node.widget("latent_type").disabled, false);
});

test("connected MODEL cannot be bypassed by combo callback", () => {
  const node = new Node();
  node.connect();
  node.choose("Qwen Image 2.1 (64ch)");
  assert.equal(node.widget("latent_type").value, "Auto");
  node.connect(null);
  assert.equal(node.widget("latent_type").value, defaultFormat);
});

test("Auto without a model can remain explicitly selected", () => {
  const node = new Node();
  node.choose("Auto");
  assert.equal(node.widget("latent_type").value, "Auto");
  assert.equal(node.widget("latent_type").disabled, false);
});

test("legacy workflow inserts exactly one value, retaining sizes, links and custom widgets", () => {
  const old = legacy();
  const graph = { nodes: [clone(old)], links: [[100, 1, 0, 82, 0, "INT"]] };
  const links = clone(graph.links);
  extension.beforeConfigureGraph(graph);
  const migrated = graph.nodes[0];
  assert.deepEqual(migrated.widgets_values.slice(0, 3), old.widgets_values.slice(0, 3));
  assert.equal(migrated.widgets_values[3], defaultFormat);
  assert.deepEqual(migrated.widgets_values.slice(4), old.widgets_values.slice(3));
  assert.deepEqual(migrated.inputs.slice(0, 3), old.inputs);
  assert.equal(migrated.inputs[3].name, "model");
  assert.deepEqual(graph.links, links);
  const node = new Node();
  node.configure(migrated);
  assert.equal(node.widget("width").value, 896);
  assert.equal(node.widget("height").value, 1152);
  assert.equal(node.widget("swap_wh").value, true); // no extra swap during load
  assert.equal(node.widget("preset_name").value, "896x1152");
  assert.equal(node.widget("size_step").value, "8");
  assert.equal(node.widget("user_preset_fold").name, "▼ User Preset");
  assert.equal(node.widget("advanced_fold").name, "▼ Advanced");
});

test("clipboard configure without graph migration also restores the legacy widget order", () => {
  const node = new Node();
  node.configure(legacy());
  assert.equal(node.widget("latent_type").value, defaultFormat);
  assert.equal(node.widget("swap_wh").value, true);
  assert.equal(node.widget("preset_select").value, "896x1152");
  assert.equal(node.inputs.at(-1).name, "model");
});

test("migration is idempotent and visits subgraphs without altering other nodes", () => {
  const other = { type: "Other", widgets_values: [1, 2, 3, true] };
  const graph = { nodes: [clone(other)], definitions: { subgraphs: [{ nodes: [legacy()] }] } };
  extension.beforeConfigureGraph(graph);
  const once = clone(graph);
  extension.beforeConfigureGraph(graph);
  assert.deepEqual(clone(graph), once);
  assert.deepEqual(graph.nodes[0], other);
});

test("old API-style short widget array gains a default, unknown modern combo is not migrated", () => {
  const short = { type: "EmptyLatentImagePlus", widgets_values: [512, 768, 1] };
  const modern = { type: "EmptyLatentImagePlus", widgets_values: [512, 768, 1, "unknown"] };
  extension.beforeConfigureGraph({ nodes: [short, modern] });
  assert.equal(short.widgets_values[3], defaultFormat);
  assert.equal(modern.widgets_values[3], "unknown");
  assert.equal(modern.widgets_values.length, 4);
});

test("save and reload in Auto remembers manual choice for disconnect", () => {
  const node = new Node();
  node.choose(manual);
  node.connect();
  const data = node.serialize();
  extension.beforeConfigureGraph({ nodes: [data] });
  const restored = new Node();
  restored.configure(data);
  assert.equal(restored.widget("latent_type").value, "Auto");
  assert.equal(restored.widget("latent_type").disabled, true);
  restored.connect(null);
  assert.equal(restored.widget("latent_type").value, manual);
});

test("graph loading connection callbacks do not overwrite saved manual mode", () => {
  const node = new Node();
  node.choose(manual);
  node.connect();
  const data = node.serialize();
  const restored = new Node();
  app.configuringGraph = true;
  restored.properties = clone(data.properties);
  restored.inputs = clone(data.inputs);
  restored.onConnectionsChange(1, 0, true);
  restored.configure(data);
  app.configuringGraph = false;
  restored.connect(null);
  assert.equal(restored.widget("latent_type").value, manual);
});

test("manual choice survives serialization, swap works on both transitions", () => {
  const node = new Node();
  node.choose(manual);
  node.widget("width").value = 768;
  node.widget("height").value = 1024;
  node.widget("swap_wh").callback(true);
  assert.deepEqual([node.widget("width").value, node.widget("height").value], [1024, 768]);
  node.widget("swap_wh").callback(false);
  assert.deepEqual([node.widget("width").value, node.widget("height").value], [768, 1024]);
  const restored = new Node();
  restored.configure(node.serialize());
  assert.equal(restored.widget("latent_type").value, manual);
});

test("preset load keeps format/model link; saving still writes only the old fields", async () => {
  const node = new Node();
  await new Promise((resolve) => setImmediate(resolve));
  node.choose(manual);
  node.connect();
  node.widget("preset_select").value = "portrait";
  node.widget("preset_load").callback();
  assert.deepEqual([node.widget("width").value, node.widget("height").value], [1024, 1344]);
  assert.equal(node.widget("latent_type").value, "Auto");
  assert.equal(node.inputs.find((i) => i.name === "model").link, 42);
  node.widget("preset_name").value = "saved";
  await node.widget("preset_save").callback();
  assert.deepEqual(Object.keys(requests.at(-1).body).sort(), ["batch_size", "height", "name", "width"]);
  assert.equal(node.widget("latent_type").value, "Auto");
});

test("original user workflow node migrates without rewriting its file", { skip: !process.env.ELIP_LEGACY_WORKFLOW }, () => {
  const file = process.env.ELIP_LEGACY_WORKFLOW;
  const original = readFileSync(file, "utf8");
  const graph = JSON.parse(original);
  const old = clone(graph.nodes.find((n) => n.type === "EmptyLatentImagePlus"));
  extension.beforeConfigureGraph(graph);
  const node = new Node();
  node.configure(graph.nodes.find((n) => n.id === old.id));
  assert.deepEqual([node.widget("width").value, node.widget("height").value], old.widgets_values.slice(0, 2));
  assert.equal(node.widget("swap_wh").value, old.widgets_values[3]);
  assert.equal(readFileSync(file, "utf8"), original);
});

test("Advanced and User Preset repeatedly expand with original sizing and stable widget identity", () => {
  const node = new Node();
  const widgets = node.widgets;
  for (const [fold, child] of [["advanced_fold", "size_step"], ["user_preset_fold", "preset_select"]]) {
    const collapsedHeight = node.size[1];
    for (let i = 0; i < 5; i++) {
      node.widget(fold).callback();
      assert.equal(node.widget(child).hidden, false);
      assert.equal(node.widget(child).type, "combo");
      assert.equal(typeof node.widget(child).computeSize, "function");
      assert.equal(node.widget(child).computeSize()[1], 20);
      assert.ok(node.size[1] > collapsedHeight);
      assert.equal(node.widgets, widgets);
      node.widget(fold).callback();
      assert.equal(node.widget(child).hidden, true);
      assert.equal(node.size[1], collapsedHeight);
      assert.equal(node.widgets, widgets);
    }
  }
});

test("modern visibility shim keeps both fold headers stable and all children reachable", () => {
  const node = new Node(true);
  const names = node.widgets.map((w) => w.name);
  const widths = [node.widget("width").value, node.widget("height").value];
  for (let cycle = 0; cycle < 20; cycle++) {
    for (const [fold, child] of [["user_preset_fold", "preset_select"], ["advanced_fold", "size_step"]]) {
      const header = node.widget(fold);
      const before = node.size[1];
      header.callback();
      assert.equal(node.widget(child).hidden, false);
      assert.ok(node.size[1] > before);
      assert.ok(header.label.startsWith("▼"));
      assert.equal(header.hidden, false);
      header.callback();
      assert.equal(node.widget(child).hidden, true);
      assert.equal(node.size[1], before);
      assert.ok(header.label.startsWith("▶"));
    }
  }
  node.widget("user_preset_fold").callback();
  node.widget("advanced_fold").callback();
  const restored = new Node(true);
  restored.configure(node.serialize());
  assert.equal(restored.widget("preset_select").hidden, false);
  assert.equal(restored.widget("size_step").hidden, false);
  assert.deepEqual(node.widgets.map((w) => w.name), names);
  assert.deepEqual([node.widget("width").value, node.widget("height").value], widths);
  restored.widget("advanced_fold").callback();
  assert.equal(restored.widget("size_step").hidden, true);
  assert.equal(restored.widget("preset_select").hidden, false);
});

test("Show Info remains hidden when disabled across Advanced collapse and reload", () => {
  const node = new Node();
  node.widget("advanced_fold").callback();
  node.widget("show_info").value = false;
  node.widget("show_info").callback(false);
  assert.equal(node.widget("info").hidden, true);
  node.widget("advanced_fold").callback();
  node.widget("advanced_fold").callback();
  assert.equal(node.widget("info").hidden, true);
  const restored = new Node();
  restored.configure(node.serialize());
  assert.equal(restored.widget("info").hidden, true);
  assert.equal(restored.widget("size_step").hidden, false);
});

test("Clamp OFF loads exact dimensions and ON uses the selected step without changing stored data", async () => {
  presets.odd = { width: 1001, height: 1003, batch_size: 2 };
  const node = new Node();
  await new Promise((resolve) => setImmediate(resolve));
  node.choose("Pixel-space (RGB)");
  node.widget("preset_select").value = "odd";
  node.widget("clamp_on_load").value = false;
  node.widget("preset_load").callback();
  assert.deepEqual([node.widget("width").value, node.widget("height").value], [1001, 1003]);
  node.widget("preset_name").value = "odd_saved";
  await node.widget("preset_save").callback();
  assert.deepEqual([requests.at(-1).body.width, requests.at(-1).body.height], [1001, 1003]);
  node.widget("clamp_on_load").value = true;
  for (const [step, expected] of [["8", [1000, 1000]], ["16", [1008, 1008]], ["64", [1024, 1024]]]) {
    node.widget("size_step").value = step;
    node.widget("preset_load").callback();
    assert.deepEqual([node.widget("width").value, node.widget("height").value], expected);
  }
  assert.deepEqual(presets.odd_saved, { width: 1001, height: 1003, batch_size: 2 });
  node.widget("clamp_on_load").value = false;
  node.widget("preset_load").callback();
  assert.deepEqual([node.widget("width").value, node.widget("height").value], [1001, 1003]);
});

test("preset API errors are shown and failed saves/deletes preserve the current selection", async () => {
  const node = new Node();
  await new Promise((resolve) => setImmediate(resolve));
  const selection = node.widget("preset_select").value;
  const before = clone(presets);
  const alertCount = alerts.length;
  failure = "Cannot read or update presets.json: invalid JSON";
  try {
    node.widget("preset_name").value = "failed_save";
    await node.widget("preset_save").callback();
    await node.widget("preset_delete").callback();
    assert.equal(node.widget("preset_select").value, selection);
    assert.deepEqual(presets, before);
    new Node();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(alerts.slice(alertCount), [failure, failure, failure]);
  } finally {
    failure = null;
  }
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
const reply = (data) => ({ ok: true, json: async () => clone(data) });

test("delayed initial GET cannot replace a saved preset; POST supplies the updated list", async () => {
  let resolveInitial;
  let reads = 0;
  const old = { portrait: { width: 512, height: 768, batch_size: 1 } };
  const fresh = { portrait: { width: 1024, height: 1344, batch_size: 1 } };
  fetchOverride = (path, options) => {
    if (options) return reply({ ok: true, presets: fresh });
    if (++reads === 1) return new Promise((resolve) => { resolveInitial = resolve; });
    return reply(fresh);
  };
  try {
    const node = new Node();
    node.widget("preset_name").value = "portrait";
    await node.widget("preset_save").callback();
    node.widget("preset_load").callback();
    assert.deepEqual([node.widget("width").value, node.widget("height").value], [1024, 1344]);
    resolveInitial(reply(old));
    await tick();
    node.widget("preset_load").callback();
    assert.deepEqual([node.widget("width").value, node.widget("height").value], [1024, 1344]);
    assert.equal(reads, 1);
  } finally { fetchOverride = null; }
});

test("delayed initial GET cannot resurrect a deleted preset", async () => {
  let resolveInitial;
  let reads = 0;
  fetchOverride = (path, options) => {
    if (options) return reply({ ok: true, presets: {} });
    if (++reads === 1) return new Promise((resolve) => { resolveInitial = resolve; });
    return reply({});
  };
  try {
    const node = new Node();
    node.widget("preset_select").value = "portrait";
    await node.widget("preset_delete").callback();
    resolveInitial(reply({ portrait: { width: 512, height: 768, batch_size: 1 } }));
    await tick();
    assert.deepEqual(clone(node.widget("preset_select").options.values), [""]);
    assert.equal(node.widget("preset_select").value, "");
    assert.equal(reads, 1);
  } finally { fetchOverride = null; }
});

test("one node serializes save/delete operations and restores button availability", async () => {
  let complete;
  let writes = 0;
  fetchOverride = (path, options) => {
    if (!options) return reply({});
    writes++;
    return new Promise((resolve) => { complete = resolve; });
  };
  try {
    const node = new Node();
    await tick();
    node.widget("preset_name").value = "new";
    const saving = node.widget("preset_save").callback();
    node.widget("preset_select").value = "existing";
    node.widget("preset_save").callback();
    node.widget("preset_delete").callback();
    assert.equal(writes, 1);
    assert.equal(node.widget("preset_save").disabled, true);
    assert.equal(node.widget("preset_delete").disabled, true);
    complete(reply({ ok: true, presets: { new: { width: 1001, height: 1003, batch_size: 2 } } }));
    await saving;
    assert.equal(node.widget("preset_save").disabled, false);
    assert.equal(node.widget("preset_delete").disabled, false);
    node.widget("clamp_on_load").value = false;
    node.widget("preset_load").callback();
    assert.deepEqual([node.widget("width").value, node.widget("height").value], [1001, 1003]);
  } finally { fetchOverride = null; }
});

test("initial GET resolving during a mutation is ignored until its POST result", async () => {
  let resolveInitial;
  let complete;
  fetchOverride = (path, options) => new Promise((resolve) => {
    if (options) complete = resolve;
    else resolveInitial = resolve;
  });
  try {
    const node = new Node();
    node.widget("preset_name").value = "new";
    const saving = node.widget("preset_save").callback();
    resolveInitial(reply({ old: { width: 512, height: 768, batch_size: 1 } }));
    await tick();
    assert.deepEqual(clone(node.widget("preset_select").options.values), []);
    complete(reply({ ok: true, presets: { new: { width: 1001, height: 1003, batch_size: 2 } } }));
    await saving;
    assert.deepEqual(clone(node.widget("preset_select").options.values), ["new"]);
  } finally { fetchOverride = null; }
});

test("network failure restores mutation buttons and keeps the cached preset", async () => {
  fetchOverride = (path, options) => {
    if (options) throw new Error("network unavailable");
    return reply({ keep: { width: 1001, height: 1003, batch_size: 1 } });
  };
  try {
    const node = new Node();
    await tick();
    node.widget("preset_name").value = "failed";
    await assert.rejects(node.widget("preset_save").callback(), /network unavailable/);
    assert.equal(node.widget("preset_save").disabled, false);
    assert.equal(node.widget("preset_delete").disabled, false);
    assert.equal(node.widget("preset_select").value, "keep");
    node.widget("clamp_on_load").value = false;
    node.widget("preset_load").callback();
    assert.deepEqual([node.widget("width").value, node.widget("height").value], [1001, 1003]);
  } finally { fetchOverride = null; }
});

function setPresetWidget(node, name, value) {
  const widget = node.widget(name);
  widget.value = value;
  widget.callback(value);
}

test("generated preset name follows both dimensions and swaps without selecting another preset", async () => {
  const node = new Node(true);
  await new Promise(setImmediate);
  const selected = node.widget("preset_select").value;
  assert.equal(node.widget("preset_name").value, "512x512");
  setPresetWidget(node, "width", 1088);
  setPresetWidget(node, "height", 1456);
  assert.equal(node.widget("preset_name").value, "1088x1456");
  setPresetWidget(node, "swap_wh", true);
  assert.equal(node.widget("preset_name").value, "1456x1088");
  assert.equal(node.widget("preset_select").value, selected);
  setPresetWidget(node, "swap_wh", false);
  assert.equal(node.widget("preset_name").value, "1088x1456");
});

test("auto name follows loaded dimensions without changing the saved key", async () => {
  const previous = presets;
  presets = { "old portrait": { width: 1089, height: 1455, batch_size: 2 } };
  try {
    const node = new Node();
    await new Promise(setImmediate);
    assert.equal(node.widget("preset_select").value, "old portrait");
    assert.equal(node.widget("preset_name").value, "512x512");
    node.widget("preset_load").callback();
    assert.equal(node.widget("preset_name").value, "1088x1456");
    assert.equal(node.widget("preset_select").value, "old portrait");
    setPresetWidget(node, "swap_wh", true);
    assert.equal(node.widget("preset_name").value, "1456x1088");
    await node.widget("preset_save").callback();
    assert.equal(requests.at(-1).body.name, "1456x1088");
    assert.deepEqual(presets["old portrait"], { width: 1089, height: 1455, batch_size: 2 });
  } finally {
    presets = previous;
  }
});

test("legacy bare size label follows current dimensions while a custom name is retained", async () => {
  const previous = presets;
  presets = { "1088×1456": { width: 1088, height: 1456, batch_size: 1 } };
  try {
    for (const [name, expected] of [["1088×1456", "1456x1088"], ["MOSS 1088×1456", "MOSS 1088×1456"]]) {
      const data = legacy();
      data.widgets_values[0] = 1456;
      data.widgets_values[1] = 1088;
      data.widgets_values[5] = "1088×1456";
      data.widgets_values[6] = name;
      data.properties.empty_latent_image_plus.selected = "1088×1456";
      const node = new Node();
      node.configure(data);
      await new Promise(setImmediate);
      assert.equal(node.widget("preset_name").value, expected);
      assert.equal(node.widget("preset_select").value, "1088×1456");
    }
  } finally {
    presets = previous;
  }
});

test("typed names survive size edits, Load, and serialization until cleared", async () => {
  const previous = presets;
  presets = { landscape: { width: 1280, height: 768, batch_size: 1 } };
  try {
    const node = new Node();
    await new Promise(setImmediate);
    setPresetWidget(node, "preset_name", "MOSS");
    setPresetWidget(node, "width", 1456);
    setPresetWidget(node, "swap_wh", true);
    setPresetWidget(node, "preset_select", "landscape");
    node.widget("preset_load").callback();
    assert.equal(node.widget("preset_name").value, "MOSS");
    setPresetWidget(node, "preset_name", "1024x576");
    const restored = new Node();
    restored.configure(node.serialize());
    setPresetWidget(restored, "width", 832);
    assert.equal(restored.widget("preset_name").value, "1024x576");
    setPresetWidget(restored, "preset_name", "");
    assert.equal(restored.widget("preset_name").value, "832x768");
    setPresetWidget(restored, "height", 960);
    assert.equal(restored.widget("preset_name").value, "832x960");
  } finally {
    presets = previous;
  }
});
