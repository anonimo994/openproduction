// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NarrativeIdentityWorkspace } from "./NarrativeIdentityWorkspace.js";
import type { NarrativeIdentityView } from "./api.js";
import type { RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Narrative identities workspace", () => {
  it("creates a manual identity without textual evidence and reflects the saved record", async () => {
    let identities: NarrativeIdentityView[] = [];
    const types = [{ relationshipTypeId:"123e4567-e89b-42d3-a456-426614174001", projectId:"fixture", name:"Amistad", category:"SOCIAL", compatibleIdentityTypes:[], directionality:"SYMMETRIC", aliases:[], status:"ACTIVE", origin:"SYSTEM", revision:1 } as unknown as RelationshipTypeDefinition];
    vi.stubGlobal("crypto", { randomUUID: () => "test-idempotency" });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/narrative-relationship-types")) return new Response(JSON.stringify({ data: types }), { status: 200 });
      if (url.includes("/relationships")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes("/narrative-identities") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { primaryName:string; type:string; aliases:string[] };
        const saved = { identityId:"123e4567-e89b-42d3-a456-426614174002", projectId:"fixture", type:body.type, primaryName:body.primaryName, aliases:body.aliases, workIds:[], origin:"MANUAL", editorialStatus:"DRAFT", provenance:[], evidenceRefs:[], sourceCandidateIds:[], mentionIds:[], revision:1, revisionTag:"1", createdAt:"2026-10-19T00:00:00.000Z", updatedAt:"2026-10-19T00:00:00.000Z", history:[] } as unknown as NarrativeIdentityView;
        identities = [saved]; return new Response(JSON.stringify({ data: saved }), { status: 201 });
      }
      if (url.includes("/narrative-identities")) return new Response(JSON.stringify({ data: identities }), { status: 200 });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<NarrativeIdentityWorkspace sessionId="fixture-session" mode="READ_WRITE" />);
    fireEvent.change(await screen.findByLabelText("Nombre"), { target: { value: "Identidad manual" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear identidad" }));
    await waitFor(() => expect(screen.getByText("Identidad creada.")).toBeTruthy());
    expect(fetchMock.mock.calls.some(([url, init]) => String(url).includes("/narrative-identities") && init?.method === "POST")).toBe(true);
    expect(screen.getByText("Identidad manual", { selector: "strong" })).toBeTruthy();
    const savedRequest = fetchMock.mock.calls.find(([url, init]) => String(url).includes("/narrative-identities") && init?.method === "POST");
    const payload = JSON.parse(String(savedRequest?.[1]?.body)) as Record<string, unknown>;
    expect(payload).toMatchObject({ primaryName:"Identidad manual", evidenceRefs:[], provenance:[], workIds:[] });
  });

  it("disables mutation controls in READ_ONLY", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify({ data: String(input).includes("relationship-types") ? [] : [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<NarrativeIdentityWorkspace sessionId="fixture-session" mode="READ_ONLY" />);
    expect(await screen.findByText("Solo lectura")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Crear identidad" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Crear tipo" })).toBeNull();
  });

  it("lets the author explicitly classify a custom directed relationship for genealogy", async () => {
    const types:RelationshipTypeDefinition[]=[];
    const fetchMock=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input);
      if(url.endsWith("/narrative-relationship-types")&&init?.method==="POST"){
        const body=JSON.parse(String(init.body)) as Record<string,unknown>;
        const created={relationshipTypeId:"123e4567-e89b-42d3-a456-426614174011",projectId:"fixture",...body,status:"ACTIVE",origin:"USER",revision:1,createdAt:"2026-10-19T00:00:00.000Z",updatedAt:"2026-10-19T00:00:00.000Z",history:[]} as unknown as RelationshipTypeDefinition;
        types.push(created);return new Response(JSON.stringify({data:created}),{status:201});
      }
      if(url.endsWith("/123e4567-e89b-42d3-a456-426614174011")&&init?.method==="PATCH"){
        const body=JSON.parse(String(init.body)) as {patch:Partial<RelationshipTypeDefinition>};
        Object.assign(types[0],body.patch,{revision:2});return new Response(JSON.stringify({data:types[0]}),{status:200});
      }
      return new Response(JSON.stringify({data:url.endsWith("/narrative-relationship-types")?types:[]}),{status:200});
    });
    vi.stubGlobal("fetch",fetchMock);
    render(<NarrativeIdentityWorkspace sessionId="fixture-session" mode="READ_WRITE"/>);
    fireEvent.change(await screen.findByLabelText("Tipo personalizado"),{target:{value:"Hijo adoptivo de"}});
    fireEvent.change(screen.getByLabelText("Forma"),{target:{value:"DIRECTED"}});
    fireEvent.change(screen.getByLabelText("Clasificación genealógica"),{target:{value:"PARENTAGE"}});
    fireEvent.change(screen.getByLabelText("Rol del primer participante"),{target:{value:"CHILD"}});
    fireEvent.click(screen.getByRole("button",{name:"Crear tipo"}));
    await waitFor(()=>expect(types).toHaveLength(1));
    const payload=JSON.parse(String(fetchMock.mock.calls.find(([url,init])=>String(url).endsWith("/narrative-relationship-types")&&init?.method==="POST")?.[1]?.body));
    expect(payload).toMatchObject({name:"Hijo adoptivo de",directionality:"DIRECTED",genealogySemantics:{kind:"PARENTAGE",sourceRole:"CHILD"}});
    expect(await screen.findByText("Hijo adoptivo de · Dirigida · Activa · Filiación · origen: descendiente")).toBeTruthy();
    expect(screen.queryByText(/PARENTAGE|CHILD/)).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Clasificar genealogía"}));
    fireEvent.change(screen.getByLabelText("Clasificación"),{target:{value:"SIBLING"}});
    fireEvent.click(screen.getByRole("button",{name:"Guardar clasificación"}));
    expect(await screen.findByText("Hijo adoptivo de · Dirigida · Activa · Hermandad")).toBeTruthy();
    const patchRequest=fetchMock.mock.calls.find(([url,init])=>String(url).endsWith("/123e4567-e89b-42d3-a456-426614174011")&&init?.method==="PATCH");
    expect(JSON.parse(String(patchRequest?.[1]?.body))).toMatchObject({expectedRevision:1,patch:{genealogySemantics:{kind:"SIBLING"}}});
    expect(screen.queryByText(/PARENTAGE|CHILD|SIBLING/)).toBeNull();
  });
});
