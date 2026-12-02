import type { AdaptationFidelity, AdaptationStrategyInput } from "../domain/adaptation-strategy.js";
import { AdaptationStrategyInputSchema } from "../domain/adaptation-strategy.js";

export function permissionsForFidelity(fidelity:AdaptationFidelity):AdaptationStrategyInput["transformationPermissions"] {
  if(fidelity==="STRICT")return{allowEventReordering:false,allowCharacterMerging:false,allowLocationMerging:false,allowNarrationCompression:false};
  if(fidelity==="FREE")return{allowEventReordering:true,allowCharacterMerging:true,allowLocationMerging:true,allowNarrationCompression:true};
  return{allowEventReordering:true,allowCharacterMerging:false,allowLocationMerging:false,allowNarrationCompression:true};
}
export function createDefaultAdaptationStrategyInput():AdaptationStrategyInput {
  return AdaptationStrategyInputSchema.parse({targetFormat:{type:"VERTICAL_SHORT_DRAMA",aspectRatio:"9:16"},durationPolicy:{minSeconds:45,targetSeconds:60,maxSeconds:90},episodeCountPolicy:{type:"AUTO"},sourceScope:{type:"FULL_WORK"},fidelityPolicy:"BALANCED",canonPolicy:"PRESERVE_CONFIRMED",pacingPolicy:"BALANCED",openingHookPolicy:"PREFERRED",hookWindowSeconds:5,endingPolicy:"CLIFFHANGER_PREFERRED",narrationPolicy:"ALLOW",dialoguePolicy:"BALANCED",adaptationPriorities:["FIDELITY","EMOTIONAL_IMPACT","PACE","CLARITY"],productionConstraints:{preferExistingAssets:false},protectedEntityIds:[],protectedFactIds:[],transformationPermissions:permissionsForFidelity("BALANCED")});
}
