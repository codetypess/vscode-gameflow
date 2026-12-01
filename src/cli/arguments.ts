import { parseArgs } from "node:util";

export const commands = {
  "canvas-create": "--out FILE [--title NAME] [--planning] [--force]",
  "canvas-inspect": "--doc FILE",
  "page-duplicate": "--doc FILE --page PAGE",
  "page-png": "--doc FILE --page PAGE --out PNG [--force]",
  "page-export-settings": "--doc FILE --page PAGE --directory RELATIVE --name NAME",
  "component-extract": "--doc FILE --page PAGE --node ID",
  "component-unbind": "--doc FILE --page PAGE --node ID [--recursive]",
  "component-apply": "--doc FILE --page PAGE --node ID [--selection JSON] [--apply]",
  "psd-import": "--doc FILE --psd PSD",
  "psd-generate": "--doc FILE --page PAGE [--out PSD] [--force]",
  "psd-bind": "--doc FILE --page PAGE --psd PSD[#LAYER_PATH]",
  "psd-inspect": "--psd PSD",
  "psd-config": "--psd PSD [--settings JSON] [--new-layer KEYS] [--out META]",
  "psd-embed": "--psd PSD --out PSD [--settings JSON] [--force]",
  "psd-slices": "--psd PSD --resources DIR [--settings JSON]",
  "psd-sync": "--doc FILE --page PAGE [--direction push|pull] [--apply] [--choices JSON] [--pairs JSON] [--out PSD] [--force]",
  "prefab-export": "--doc FILE --page PAGE --prefabs DIR --resources DIR [--target RELATIVE.lh] [--allow-missing]",
  "prefab-bind": "--doc FILE --page PAGE --prefabs DIR --target RELATIVE.lh",
  "prefab-sync": "--doc FILE --page PAGE --prefabs DIR [--resources DIR] [--target RELATIVE.lh] [--direction push|pull] [--apply] [--choices JSON] [--allow-missing]",
  "skill-install": "--project DIR [--force]"
} as const;
export type Command = keyof typeof commands;
export const help = Object.entries(commands).map(([name, usage]) => name + " " + usage).join("\n");
const flags = new Set(["planning","force","apply","recursive","allow-missing"]);
export class Args {
  private values: Record<string,string | boolean | undefined>;
  constructor(readonly command: Command, args: string[]) {
    const options = Object.fromEntries([...commands[command].matchAll(/--([a-z-]+)/g)].map(([,key])=>[key,{type:flags.has(key) ? "boolean" as const : "string" as const}]));
    this.values = parseArgs({args,options,strict:true}).values;
    for (const [,key] of commands[command].replace(/\[[^\]]+\]/g,"").matchAll(/--([a-z-]+)/g)) this.get(key);
    if (this.value("direction") && !["push","pull"].includes(this.get("direction"))) throw new Error("--direction 须为 push 或 pull。");
    if (this.has("choices") && !this.has("apply")) throw new Error("--choices 需要 --apply。");
  }
  has(key: string) { return !!this.values[key]; }
  value(key: string) { const v = this.values[key]; return typeof v === "string" ? v : undefined; }
  get(key: string) { const v = this.value(key); if (!v?.trim()) throw new Error("缺少 --" + key); return v; }
}
