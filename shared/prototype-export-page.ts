import type { GameFlowPage } from "./model";
import { nodeSlots } from "./prefab-export";

export function prototypeExportPage(page:GameFlowPage):GameFlowPage {
  return {...page,nodes:page.nodes.map(node=>{
    const slots=nodeSlots(node);
    if(!slots.some(([,slot])=>slot?.art)) return node;
    const copy={...node};
    for(const [field,slot] of slots) if(slot?.art) copy[field]=slot.custom?{custom:slot.custom}:slot.builtin?{builtin:slot.builtin}:null;
    return copy;
  })};
}
