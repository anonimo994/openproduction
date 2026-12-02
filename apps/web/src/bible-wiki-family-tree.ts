import type { RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";
import type { NarrativeRelationshipSummary } from "./api.js";
import type { NarrativeIdentityView } from "./api.js";

type GenealogySemantics = NonNullable<NonNullable<RelationshipTypeDefinition["genealogySemantics"]>>;
export type FamilyKind = GenealogySemantics["kind"];
export type FamilyTreeNode = { identityId:string; identity:NarrativeIdentityView|null; x:number; y:number; central:boolean; kinds:FamilyKind[] };
export type FamilyTreeEdge = { relationship:NarrativeRelationshipSummary; type:RelationshipTypeDefinition|undefined; kind:FamilyKind; fromIdentityId:string; toIdentityId:string; controlX:number; controlY:number; key:string };
export type FamilyTreeIssue = { relationshipId:string; message:string };

const inverseSemantics = (value:GenealogySemantics):GenealogySemantics => value.kind === "PARENTAGE"
  ? { kind:"PARENTAGE", sourceRole:value.sourceRole === "PARENT" ? "CHILD" : "PARENT" }
  : value;

function semanticsFor(type:RelationshipTypeDefinition|undefined, byId:Map<string,RelationshipTypeDefinition>) {
  if (!type) return undefined;
  if (type.genealogySemantics === null) return undefined;
  if (type.genealogySemantics) return type.genealogySemantics;
  const inverse = type.inverseTypeId ? byId.get(type.inverseTypeId) : undefined;
  return inverse?.genealogySemantics ? inverseSemantics(inverse.genealogySemantics) : undefined;
}

function isCompatible(type:RelationshipTypeDefinition, relation:NarrativeRelationshipSummary, semantics:GenealogySemantics, byId:Map<string,RelationshipTypeDefinition>) {
  if (relation.direction !== type.directionality) return false;
  if (semantics.kind === "PARENTAGE") return relation.direction === "DIRECTED" && relation.participants.length === 2 && Boolean(semantics.sourceRole);
  if (relation.direction === "SYMMETRIC") return type.directionality === "SYMMETRIC";
  const inverse = type.inverseTypeId ? byId.get(type.inverseTypeId) : undefined;
  const inverseSemanticsValue = inverse?.genealogySemantics;
  return type.directionality === "DIRECTED" && Boolean(inverse) && inverse?.directionality === "DIRECTED" && (!inverse?.inverseTypeId || inverse.inverseTypeId === type.relationshipTypeId) && inverseSemanticsValue?.kind === semantics.kind;
}

const orderKinds = (kinds:FamilyKind[]) => [...new Set(kinds)].sort((a,b) => ["PARENTAGE","SIBLING","PARTNERSHIP"].indexOf(a)-["PARENTAGE","SIBLING","PARTNERSHIP"].indexOf(b));

export function projectFamilyTree(central:NarrativeIdentityView, identities:NarrativeIdentityView[], relationships:NarrativeRelationshipSummary[], types:RelationshipTypeDefinition[]) {
  const identitiesById=new Map(identities.map((item)=>[item.identityId,item])); identitiesById.set(central.identityId,central);
  const typesById=new Map(types.map((item)=>[item.relationshipTypeId,item]));
  const issues:FamilyTreeIssue[]=[];
  const relatedKinds=new Map<string,FamilyKind[]>();
  const edges:Omit<FamilyTreeEdge,"controlX"|"controlY">[]=[];
  const includedRelationships=new Map<string,NarrativeRelationshipSummary>();
  for(const relation of relationships){
    const centralIndex=relation.participants.findIndex((item)=>item.identityId===central.identityId);
    if(centralIndex<0) continue;
    const type=typesById.get(relation.relationshipTypeId);
    const semantics=semanticsFor(type,typesById);
    if(!type || !semantics){
      issues.push({relationshipId:relation.relationshipId,message:"El vínculo no tiene semántica genealógica explícita; se conserva fuera del árbol."});
      continue;
    }
    if(!isCompatible(type,relation,semantics,typesById)){
      issues.push({relationshipId:relation.relationshipId,message:"La semántica, la dirección o los participantes no son compatibles con el árbol V1; el vínculo no se reinterpretó."});
      continue;
    }
    const others=relation.participants.filter((_,index)=>index!==centralIndex);
    if(semantics.kind==="PARENTAGE" && relation.participants.length!==2){
      issues.push({relationshipId:relation.relationshipId,message:"La filiación multiparticipante es ambigua para el árbol V1 y se conserva fuera de la representación."});
      continue;
    }
    includedRelationships.set(relation.relationshipId,relation);
    for(const other of others){
      const familyKinds=relatedKinds.get(other.identityId)??[];
      familyKinds.push(semantics.kind); relatedKinds.set(other.identityId,familyKinds);
      let fromIdentityId=central.identityId, toIdentityId=other.identityId;
      if(semantics.kind==="PARENTAGE"){
        const sourceIsParent=semantics.sourceRole==="PARENT";
        const centralIsSource=centralIndex===0;
        const centralIsParent=sourceIsParent===centralIsSource;
        fromIdentityId=centralIsParent?central.identityId:other.identityId;
        toIdentityId=centralIsParent?other.identityId:central.identityId;
      }
      edges.push({relationship:relation,type,kind:semantics.kind,fromIdentityId,toIdentityId,key:`${relation.relationshipId}:${other.identityId}:${semantics.kind}`});
    }
  }

  for(const id of relatedKinds.keys()){
    const kinds=relatedKinds.get(id)!;
    if(kinds.includes("PARENTAGE") && new Set(kinds).has("PARENTAGE")){
      const parentDirections=edges.filter((edge)=>edge.kind==="PARENTAGE" && (edge.fromIdentityId===central.identityId && edge.toIdentityId===id || edge.fromIdentityId===id && edge.toIdentityId===central.identityId));
      if(new Set(parentDirections.map((edge)=>`${edge.fromIdentityId}>${edge.toIdentityId}`)).size>1) issues.push({relationshipId:parentDirections[0]!.relationship.relationshipId,message:"Hay vínculos de filiación en ambos sentidos entre los miembros. Se muestran sin corregir; revisa el posible ciclo editorial."});
    }
  }

  const nodeIds=[...relatedKinds.keys()];
  const parents=nodeIds.filter((id)=>edges.some((edge)=>edge.kind==="PARENTAGE"&&edge.fromIdentityId===id&&edge.toIdentityId===central.identityId)).sort((a,b)=>(identitiesById.get(a)?.primaryName??a).localeCompare(identitiesById.get(b)?.primaryName??b));
  const children=nodeIds.filter((id)=>!parents.includes(id)&&edges.some((edge)=>edge.kind==="PARENTAGE"&&edge.fromIdentityId===central.identityId&&edge.toIdentityId===id)).sort((a,b)=>(identitiesById.get(a)?.primaryName??a).localeCompare(identitiesById.get(b)?.primaryName??b));
  const siblings=nodeIds.filter((id)=>relatedKinds.get(id)!.includes("SIBLING")&&!parents.includes(id)&&!children.includes(id)).sort((a,b)=>(identitiesById.get(a)?.primaryName??a).localeCompare(identitiesById.get(b)?.primaryName??b));
  const partners=nodeIds.filter((id)=>relatedKinds.get(id)!.includes("PARTNERSHIP")&&!parents.includes(id)&&!children.includes(id)&&!siblings.includes(id)).sort((a,b)=>(identitiesById.get(a)?.primaryName??a).localeCompare(identitiesById.get(b)?.primaryName??b));
  const maxLane=Math.max(siblings.length,partners.length,1), height=Math.max(720,500+maxLane*150), width=Math.max(1000,Math.max(parents.length,children.length)*190+300);
  const nodes:FamilyTreeNode[]=[{identityId:central.identityId,identity:central,x:width/2,y:height/2,central:true,kinds:[]}];
  const addRow=(ids:string[],y:number)=>ids.forEach((id,index)=>nodes.push({identityId:id,identity:identitiesById.get(id)??null,x:width/2+(index-(ids.length-1)/2)*190,y,central:false,kinds:orderKinds(relatedKinds.get(id)??[])}));
  const addRail=(ids:string[],x:number)=>ids.forEach((id,index)=>nodes.push({identityId:id,identity:identitiesById.get(id)??null,x,y:height/2+(index-(ids.length-1)/2)*150,central:false,kinds:orderKinds(relatedKinds.get(id)??[])}));
  addRow(parents,120); addRow(children,height-110); addRail(siblings,130); addRail(partners,width-130);
  const byNode=new Map(nodes.map((node)=>[node.identityId,node]));
  const parallel=new Map<string,typeof edges>();
  for(const edge of edges){const pair=[edge.fromIdentityId,edge.toIdentityId].sort().join(":");const group=parallel.get(pair)??[];group.push(edge);parallel.set(pair,group);}
  const positioned:FamilyTreeEdge[]=[];
  for(const group of parallel.values()) group.forEach((edge,index)=>{const from=byNode.get(edge.fromIdentityId)!,to=byNode.get(edge.toIdentityId)!;const dx=to.x-from.x,dy=to.y-from.y,length=Math.hypot(dx,dy)||1,offset=(index-(group.length-1)/2)*36;positioned.push({...edge,controlX:(from.x+to.x)/2-(dy/length)*offset,controlY:(from.y+to.y)/2+(dx/length)*offset});});
  return {nodes,edges:positioned,relationships:[...includedRelationships.values()],issues,width,height};
}

export const familyKindLabel=(kind:FamilyKind)=>kind==="PARENTAGE"?"Filiación":kind==="SIBLING"?"Hermandad":"Pareja";
