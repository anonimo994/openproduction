import { describe, expect, it } from "vitest";
import type { NarrativeRelationship, RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";
import type { NarrativeIdentityView } from "./api.js";
import { projectIdentityGraph } from "./bible-wiki-relationship-graph.js";

const identity = (identityId: string, primaryName: string) => ({ identityId, projectId:"fixture", type:"LOCATION", primaryName, aliases:[], workIds:[], origin:"MANUAL", editorialStatus:"DRAFT", provenance:[], evidenceRefs:[], sourceCandidateIds:[], mentionIds:[], revision:1, revisionTag:"1", createdAt:"2026-10-19T00:00:00.000Z", updatedAt:"2026-10-19T00:00:00.000Z", history:[] }) as unknown as NarrativeIdentityView;
const type = (id: string, name: string, directionality: "DIRECTED" | "SYMMETRIC", status: "ACTIVE" | "ARCHIVED" = "ACTIVE") => ({ relationshipTypeId:id, projectId:"fixture", name, description:`Descripción ${name}`, category:"CUSTOM", compatibleIdentityTypes:[], directionality, aliases:[], status, origin:"USER", revision:1, createdAt:"2026-10-19T00:00:00.000Z", updatedAt:"2026-10-19T00:00:00.000Z", history:[] }) as unknown as RelationshipTypeDefinition;
const relation = (id: string, typeId: string, direction: "DIRECTED" | "SYMMETRIC", participants: { identityId:string; role:string }[]) => ({ relationshipId:id, projectId:"fixture", workIds:[], relationshipTypeId:typeId, participants, direction, evidenceRefs:[], provenance:[], origin:"MANUAL", editorialStatus:"REVIEWED", canonFactIds:[], revision:1, createdAt:"2026-10-19T00:00:00.000Z", updatedAt:"2026-10-19T00:00:00.000Z", history:[] }) as unknown as NarrativeRelationship;

const A="11111111-1111-4111-8111-111111111111", B="22222222-2222-4222-8222-222222222222", C="33333333-3333-4333-8333-333333333333";

describe("Bible Wiki relationship graph projection", () => {
  it("projects only direct neighbors, supports arbitrary identity kinds, and keeps the center for empty relationships", () => {
    const graph=projectIdentityGraph(identity(A,"Lugar central"),[identity(A,"Lugar central"),identity(B,"Organización")],[],[]);
    expect(graph.nodes).toHaveLength(1); expect(graph.nodes[0]).toMatchObject({identityId:A,central:true}); expect(graph.edges).toHaveLength(0);
  });

  it("retains custom and archived types, symmetric edges, directed participant order, and parallel relations", () => {
    const central=identity(A,"Lugar central"), other=identity(B,"Familia"), third=identity(C,"Objeto");
    const symmetric=type("44444444-4444-4444-8444-444444444444","Protector secreto","SYMMETRIC","ARCHIVED");
    const directed=type("55555555-5555-4555-8555-555555555555","Mentoría personalizada","DIRECTED");
    const graph=projectIdentityGraph(central,[central,other,third],[
      relation("66666666-6666-4666-8666-666666666666",symmetric.relationshipTypeId,"SYMMETRIC",[{identityId:A,role:"Protegido"},{identityId:B,role:"Protector"}]),
      relation("77777777-7777-4777-8777-777777777777",directed.relationshipTypeId,"DIRECTED",[{identityId:B,role:"Mentora"},{identityId:A,role:"Aprendiz"}]),
      relation("88888888-8888-4888-8888-888888888888",directed.relationshipTypeId,"DIRECTED",[{identityId:A,role:"Guía"},{identityId:B,role:"Aprendiz"},{identityId:C,role:"Aprendiz"}]),
    ],[symmetric,directed]);
    expect(graph.nodes.map((node)=>node.identityId)).toEqual(expect.arrayContaining([A,B,C]));
    expect(graph.edges).toHaveLength(4);
    expect(graph.edges.find((edge)=>edge.relationship.relationshipId==="66666666-6666-4666-8666-666666666666")).toMatchObject({directed:false,type:symmetric});
    expect(graph.edges.find((edge)=>edge.relationship.relationshipId==="77777777-7777-4777-8777-777777777777")).toMatchObject({fromIdentityId:B,toIdentityId:A,directed:true,type:directed});
    expect(graph.edges.filter((edge)=>edge.fromIdentityId===A&&edge.toIdentityId===B)).toHaveLength(2);
    const pairEdges=graph.edges.filter((edge)=>new Set([edge.fromIdentityId,edge.toIdentityId]).has(B)&&new Set([edge.fromIdentityId,edge.toIdentityId]).has(A));
    expect(pairEdges).toHaveLength(3);
    expect(new Set(pairEdges.map((edge)=>`${edge.controlX}:${edge.controlY}`)).size).toBe(3);
  });

  it("keeps an unresolved participant identifiable without inventing its identity", () => {
    const central=identity(A,"A");
    const missing="99999999-9999-4999-8999-999999999999";
    const graph=projectIdentityGraph(central,[central],[relation("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","SYMMETRIC",[{identityId:A,role:"A"},{identityId:missing,role:"B"}])],[]);
    expect(graph.nodes.find((node)=>node.identityId===missing)).toMatchObject({identity:null,central:false});
    expect(graph.edges[0]).toMatchObject({directed:false,type:undefined});
  });

  it("draws one incoming edge when the selected identity is a target in a multi-participant directed relation", () => {
    const central=identity(C,"Destino C"), source=identity(A,"Origen A"), peer=identity(B,"Destino B");
    const directed=type("cccccccc-cccc-4ccc-8ccc-cccccccccccc","Custodia", "DIRECTED");
    const graph=projectIdentityGraph(central,[central,source,peer],[relation("dddddddd-dddd-4ddd-8ddd-dddddddddddd",directed.relationshipTypeId,"DIRECTED",[{identityId:A,role:"Responsable"},{identityId:B,role:"Custodiado"},{identityId:C,role:"Custodiado"}])],[directed]);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({fromIdentityId:A,toIdentityId:C,directed:true});
  });
});
