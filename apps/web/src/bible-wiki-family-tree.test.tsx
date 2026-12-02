import { describe,expect,it } from "vitest";
import type { NarrativeRelationship,RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";
import type { NarrativeIdentityView } from "./api.js";
import { projectFamilyTree } from "./bible-wiki-family-tree.js";

const id=(n:number)=>`${String(n).padStart(8,"0")}-1111-4111-8111-111111111111`;
const identity=(n:number,name:string)=>({identityId:id(n),projectId:"fixture",type:"CHARACTER",primaryName:name,aliases:[],workIds:[],origin:"MANUAL",editorialStatus:"DRAFT",provenance:[],evidenceRefs:[],sourceCandidateIds:[],mentionIds:[],revision:1,revisionTag:"1",createdAt:"2026-10-19T00:00:00.000Z",updatedAt:"2026-10-19T00:00:00.000Z",history:[]}) as unknown as NarrativeIdentityView;
const type=(n:number,name:string,directionality:"DIRECTED"|"SYMMETRIC",genealogySemantics?:RelationshipTypeDefinition["genealogySemantics"],inverseTypeId?:string)=>({relationshipTypeId:id(n),projectId:"fixture",name,category:"CUSTOM",compatibleIdentityTypes:[],directionality,genealogySemantics,inverseTypeId,aliases:[],status:"ACTIVE",origin:"USER",revision:1,createdAt:"2026-10-19T00:00:00.000Z",updatedAt:"2026-10-19T00:00:00.000Z",history:[]}) as unknown as RelationshipTypeDefinition;
const relation=(n:number,typeId:string,direction:"DIRECTED"|"SYMMETRIC",participants:{identityId:string;role:string}[])=>({relationshipId:id(n),projectId:"fixture",workIds:[],relationshipTypeId:typeId,participants,direction,evidenceRefs:[],provenance:[],origin:"MANUAL",editorialStatus:"REVIEWED",canonFactIds:[],revision:1,createdAt:"2026-10-19T00:00:00.000Z",updatedAt:"2026-10-19T00:00:00.000Z",history:[]}) as unknown as NarrativeRelationship;
const A=identity(1,"A"),B=identity(2,"B"),C=identity(3,"C"),D=identity(4,"D");

describe("Bible Wiki family tree projection",()=>{
  it("shows only explicit parentage and accepts multiple registered parents without inferring ancestors",()=>{
    const parent=type(11,"Progenitor de","DIRECTED",{kind:"PARENTAGE",sourceRole:"PARENT"});
    const relations=[relation(21,parent.relationshipTypeId,"DIRECTED",[{identityId:id(2),role:"Progenitor"},{identityId:id(1),role:"Hijo"}]),relation(22,parent.relationshipTypeId,"DIRECTED",[{identityId:id(3),role:"Progenitora"},{identityId:id(1),role:"Hija"}])];
    const tree=projectFamilyTree(A,[A,B,C,D],relations,[parent]);
    expect(tree.nodes.map((node)=>node.identityId)).toEqual(expect.arrayContaining([id(2),id(3)]));expect(tree.nodes).not.toContainEqual(expect.objectContaining({identityId:id(4)}));expect(tree.edges).toHaveLength(2);expect(tree.edges.every((edge)=>edge.toIdentityId===A.identityId)).toBe(true);
  });
  it("interprets an explicitly declared child-as-source type and its declared inverse",()=>{
    const child=type(11,"Hijo de","DIRECTED",{kind:"PARENTAGE",sourceRole:"CHILD"},id(12));const parent=type(12,"Progenitor de","DIRECTED",{kind:"PARENTAGE",sourceRole:"PARENT"},child.relationshipTypeId);
    const tree=projectFamilyTree(B,[A,B],[relation(21,child.relationshipTypeId,"DIRECTED",[{identityId:id(2),role:"Hijo"},{identityId:id(1),role:"Progenitor"}])],[child,parent]);
    expect(tree.edges[0]).toMatchObject({fromIdentityId:A.identityId,toIdentityId:B.identityId,kind:"PARENTAGE"});
  });
  it("supports custom symmetric sibling and partnership types with distinct semantic labels",()=>{
    const sibling=type(11,"Cohorte de cuna","SYMMETRIC",{kind:"SIBLING"}),partner=type(12,"Compañero de vida","SYMMETRIC",{kind:"PARTNERSHIP"});
    const tree=projectFamilyTree(A,[A,B,C],[relation(21,sibling.relationshipTypeId,"SYMMETRIC",[{identityId:id(1),role:"Hermana"},{identityId:id(2),role:"Hermano"}]),relation(22,partner.relationshipTypeId,"SYMMETRIC",[{identityId:id(1),role:"Pareja"},{identityId:id(3),role:"Pareja"}])],[sibling,partner]);
    expect(tree.edges.map((edge)=>edge.kind)).toEqual(["SIBLING","PARTNERSHIP"]);expect(tree.nodes.find((node)=>node.identityId===C.identityId)?.kinds).toContain("PARTNERSHIP");
  });
  it("does not infer family from a familiar-looking name or generic family category",()=>{
    const unclassified=type(11,"Madre de","DIRECTED",undefined);(unclassified as {category:string}).category="FAMILY";
    const tree=projectFamilyTree(A,[A,B],[relation(21,unclassified.relationshipTypeId,"DIRECTED",[{identityId:id(2),role:"Madre"},{identityId:id(1),role:"Hija"}])],[unclassified]);
    expect(tree.nodes).toHaveLength(1);expect(tree.edges).toHaveLength(0);expect(tree.issues).toHaveLength(1);
  });
  it("keeps missing identities visible and reports incompatible relations without throwing",()=>{
    const parent=type(11,"Progenitor","DIRECTED",{kind:"PARENTAGE",sourceRole:"PARENT"});const missing=id(99);
    const tree=projectFamilyTree(A,[A],[relation(21,parent.relationshipTypeId,"DIRECTED",[{identityId:id(1),role:"Padre"},{identityId:missing,role:"Hija"}]),relation(22,parent.relationshipTypeId,"SYMMETRIC",[{identityId:id(1),role:"A"},{identityId:id(3),role:"B"}])],[parent]);
    expect(tree.nodes.find((node)=>node.identityId===missing)?.identity).toBeNull();expect(tree.edges).toHaveLength(1);expect(tree.issues).toHaveLength(1);
  });
  it("reports contradictory parent cycles and bounds the view to direct links",()=>{
    const parent=type(11,"Parentesco explícito","DIRECTED",{kind:"PARENTAGE",sourceRole:"PARENT"});
    const tree=projectFamilyTree(A,[A,B,C],[relation(21,parent.relationshipTypeId,"DIRECTED",[{identityId:id(1),role:"Padre"},{identityId:id(2),role:"Hijo"}]),relation(22,parent.relationshipTypeId,"DIRECTED",[{identityId:id(2),role:"Padre"},{identityId:id(1),role:"Hijo"}])],[parent]);
    expect(tree.nodes.filter((node)=>node.identityId===B.identityId)).toHaveLength(1);expect(tree.edges).toHaveLength(2);expect(tree.issues.some((issue)=>issue.message.includes("ciclo"))).toBe(true);expect(tree.nodes).not.toContainEqual(expect.objectContaining({identityId:C.identityId}));
  });
  it("returns a central identity and no family facts for an empty neighborhood",()=>{
    const tree=projectFamilyTree(A,[A],[],[]);expect(tree.nodes).toHaveLength(1);expect(tree.edges).toHaveLength(0);expect(tree.relationships).toEqual([]);
  });
});
