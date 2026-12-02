// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BibleWikiWorkspace } from "./BibleWikiWorkspace.js";
import type { NarrativeIdentityView } from "./api.js";
import type { NarrativeRelationship, RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

const identity = (id: string, name: string, aliases: string[] = []) => ({ identityId:id, projectId:"fixture", type:"CHARACTER", primaryName:name, aliases, workIds:[], origin:"MANUAL", editorialStatus:"DRAFT", provenance:["Creada manualmente"], evidenceRefs:[], sourceCandidateIds:[], mentionIds:[], revision:1, revisionTag:"1", createdAt:"2026-10-19T00:00:00.000Z", updatedAt:"2026-10-19T00:00:00.000Z", history:[] }) as unknown as NarrativeIdentityView;

describe("Bible Wiki workspace", () => {
  it("switches between identities and timeline through one accessible contextual selector in READ_ONLY", async () => {
    const person = identity("10101010-1010-4010-8010-101010101010", "Persona de prueba");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(!init?.method || init.method === "GET").toBe(true);
      const url = String(input);
      const data = url.endsWith("/narrative-identities") ? [person] : [];
      return new Response(JSON.stringify({ data }), { status:200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<BibleWikiWorkspace sessionId="view-session" stableProjectId="view-project" mode="READ_ONLY" bible={null} notes={[]} onRefresh={async()=>undefined} onManageIdentity={vi.fn()} />);

    expect(await screen.findByRole("heading", { name:"Identidades" })).toBeTruthy();
    const selector = screen.getByRole("combobox", { name:"Vista de Biblia Wiki" });
    expect((selector as HTMLSelectElement).value).toBe("IDENTITIES");
    expect(screen.getByText("1 registro en el proyecto", { exact:false })).toBeTruthy();
    expect(screen.queryByRole("group", { name:"Área de Biblia Wiki" })).toBeNull();
    expect(screen.queryByRole("button", { name:"Nuevo acontecimiento" })).toBeNull();

    fireEvent.change(selector, { target:{ value:"TIMELINE" } });
    expect(await screen.findByRole("heading", { name:"Cronología narrativa" })).toBeTruthy();
    expect((screen.getByRole("combobox", { name:"Vista de Biblia Wiki" }) as HTMLSelectElement).value).toBe("TIMELINE");
    expect(screen.getByText(/Organiza los acontecimientos/)).toBeTruthy();
    expect(screen.queryByRole("button", { name:/Identidades|Cronología/ })).toBeNull();
    expect(screen.queryByRole("button", { name:"Nuevo acontecimiento" })).toBeNull();

    fireEvent.change(screen.getByRole("combobox", { name:"Vista de Biblia Wiki" }), { target:{ value:"IDENTITIES" } });
    expect(await screen.findByRole("heading", { name:"Persona de prueba" })).toBeTruthy();
    expect(fetchMock.mock.calls.every(([, request]) => !request?.method || request.method === "GET")).toBe(true);
  });

  it("keeps management and timeline creation actions in their contextual READ_WRITE headers", async () => {
    const person = identity("20202020-2020-4020-8020-202020202020", "Persona editable");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const data = url.endsWith("/narrative-identities") ? [person] : [];
      return new Response(JSON.stringify({ data }), { status:200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<BibleWikiWorkspace sessionId="write-view-session" stableProjectId="write-view-project" mode="READ_WRITE" bible={null} notes={[]} onRefresh={async()=>undefined} onManageIdentity={vi.fn()} />);

    expect(await screen.findByRole("heading", { name:"Identidades" })).toBeTruthy();
    expect(screen.getByRole("button", { name:"Administrar" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name:"Vista de Biblia Wiki" }), { target:{ value:"TIMELINE" } });
    expect(await screen.findByRole("button", { name:"Nuevo acontecimiento" })).toBeTruthy();
  });

  it("shows loading while a request is pending and allows retry after a query error", async () => {
    const a = identity("11111111-1111-4111-8111-111111111111", "Personaje A");
    let identityRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/narrative-identities")) {
        identityRequests += 1;
        if (identityRequests === 1) return new Response(JSON.stringify({ error:{ code:"TEMPORARY", message:"Error temporal" } }), { status:503 });
        return new Response(JSON.stringify({ data:[a] }), { status:200 });
      }
      return new Response(JSON.stringify({ data:[] }), { status:200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<BibleWikiWorkspace sessionId="retry-session" stableProjectId="retry-project" mode="READ_ONLY" bible={null} notes={[]} onRefresh={async()=>undefined} onManageIdentity={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Error temporal");
    fireEvent.click(screen.getByRole("button", { name:"Reintentar" }));
    expect(await screen.findByRole("heading", { name:"Personaje A" })).toBeTruthy();
    expect(identityRequests).toBe(2);
  });

  it("searches aliases, navigates a custom relationship between stable identities, and remains read-only", async () => {
    const a = identity("11111111-1111-4111-8111-111111111111", "Personaje A", ["Alias A"]);
    const b = identity("22222222-2222-4222-8222-222222222222", "Personaje B");
    const type = { relationshipTypeId:"33333333-3333-4333-8333-333333333333", projectId:"fixture", name:"Amigo de la infancia", description:"Tipo guardado", category:"SOCIAL", compatibleIdentityTypes:[], directionality:"SYMMETRIC", aliases:[], status:"ARCHIVED", origin:"USER", revision:1 } as unknown as RelationshipTypeDefinition;
    const relationship = { relationshipId:"44444444-4444-4444-8444-444444444444", projectId:"fixture", workIds:[], relationshipTypeId:type.relationshipTypeId, participants:[{identityId:a.identityId,role:"A"},{identityId:b.identityId,role:"B"}], direction:"SYMMETRIC", description:"Vínculo registrado", period:{label:"Infancia"}, evidenceRefs:[], provenance:[], origin:"MANUAL", editorialStatus:"DRAFT", canonFactIds:[], revision:1, createdAt:"2026-10-19T00:00:00.000Z", updatedAt:"2026-10-19T00:00:00.000Z", history:[] } as unknown as NarrativeRelationship;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const data = url.endsWith("/narrative-relationship-types") ? [type] : url.endsWith("/narrative-identities") ? [a,b] : url.includes("/narrative-identities/") ? [relationship] : url.includes("/narrative-relationships/") ? relationship : [];
      expect(!init?.method || init.method === "GET").toBe(true);
      return new Response(JSON.stringify({ data }), { status:200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<BibleWikiWorkspace sessionId="fixture-session" stableProjectId="fixture-project" mode="READ_ONLY" bible={null} notes={[]} onRefresh={async()=>undefined} onManageIdentity={vi.fn()} />);
    expect(await screen.findByRole("heading", { name:"Personaje A" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Buscar identidades Wiki"), { target:{value:"Alias A"} });
    expect(screen.getByRole("button", { name:/Personaje A/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Buscar identidades Wiki"), { target:{value:""} });
    fireEvent.click(screen.getByRole("button", { name:"Relaciones visuales" }));
    expect(screen.getByRole("group", { name:"Grafo de relaciones de Personaje A" })).toBeTruthy();
    const edge=screen.getByRole("button", { name:/Amigo de la infancia · tipo archivado · Simétrica/ });
    fireEvent.click(edge);
    expect(edge.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Vínculo registrado")).toBeTruthy();
    expect(screen.getByText("Etapa o periodo: Infancia")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name:"Ver historial" }));
    expect(await screen.findByText(/no tiene revisiones registradas/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name:"Volver al detalle vigente" }));
    fireEvent.click(screen.getByRole("button", { name:"Centrar grafo y abrir ficha de Personaje B, Personaje" }));
    expect(await screen.findByRole("heading", { name:"Personaje B" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name:"Volver a Personaje A" }));
    expect(await screen.findByRole("heading", { name:"Personaje A" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name:"Ficha" }));
    fireEvent.click(screen.getByRole("button", { name:"Abrir ficha de Personaje B" }));
    expect(await screen.findByRole("heading", { name:"Personaje B" })).toBeTruthy();
    expect(screen.getByText(/Amigo de la infancia/)).toBeTruthy();
    expect(screen.getByText(/tipo archivado/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name:"Abrir ficha de Personaje A" }));
    await waitFor(() => expect(screen.getByRole("heading", { name:"Personaje A" })).toBeTruthy());
    expect(screen.getByText("Solo lectura")).toBeTruthy();
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("shows a clear state when an identity has no registered relationships", async () => {
    const lone = identity("55555555-5555-4555-8555-555555555555", "Sin vínculos");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      return new Response(JSON.stringify({ data:url.endsWith("/narrative-identities") ? [lone] : [] }), { status:200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<BibleWikiWorkspace sessionId="empty-fixture" stableProjectId="empty-project" mode="READ_ONLY" bible={null} notes={[]} onRefresh={async()=>undefined} onManageIdentity={vi.fn()} />);
    expect(await screen.findByRole("heading", { name:"Sin vínculos" })).toBeTruthy();
    expect(await screen.findByText("No hay relaciones registradas para esta identidad.")).toBeTruthy();
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("loads relationship history only on request, identifies current revision and returns to the live detail", async () => {
    const a=identity("71111111-1111-4111-8111-111111111111","Persona A"), b=identity("72222222-2222-4222-8222-222222222222","Persona B");
    const type={relationshipTypeId:"73333333-3333-4333-8333-333333333333",projectId:"fixture",name:"Alianza",category:"SOCIAL",compatibleIdentityTypes:[],directionality:"SYMMETRIC",aliases:[],status:"ACTIVE",origin:"USER",revision:1} as unknown as RelationshipTypeDefinition;
    const relation={relationshipId:"74444444-4444-4444-8444-444444444444",projectId:"fixture",workIds:[],relationshipTypeId:type.relationshipTypeId,participants:[{identityId:a.identityId,role:"A"},{identityId:b.identityId,role:"B"}],direction:"SYMMETRIC",description:"Detalle vigente",evidenceRefs:[],provenance:["Usuario"],origin:"MANUAL",editorialStatus:"DRAFT",canonFactIds:[],revision:2,createdAt:"2026-10-19T00:00:00.000Z",updatedAt:"2026-10-19T00:02:00.000Z"} as unknown as NarrativeRelationship;
    const relationSummary={...relation}; delete (relationSummary as Partial<NarrativeRelationship>).history;
    const full={...relation,history:[{revision:2,changedAt:"2026-10-19T00:02:00.000Z",actor:"USER",summary:"Relación actualizada"},{revision:1,changedAt:"2026-10-19T00:00:00.000Z",actor:"USER",summary:"Relación creada"}]} as NarrativeRelationship;
    const fetchMock=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{expect(!init?.method||init.method==="GET").toBe(true);const url=String(input);const data=url.endsWith("/narrative-relationship-types")?[type]:url.endsWith("/narrative-identities")?[a,b]:url.includes("/narrative-identities/")?[relationSummary]:url.includes("/narrative-relationships/")?full:[];return new Response(JSON.stringify({data}),{status:200});});
    vi.stubGlobal("fetch",fetchMock);
    render(<BibleWikiWorkspace sessionId="history-session" stableProjectId="history-project" mode="READ_ONLY" bible={null} notes={[]} onRefresh={async()=>undefined} onManageIdentity={vi.fn()}/>);
    expect(await screen.findByRole("heading",{name:"Persona A"})).toBeTruthy();
    expect(await screen.findByText("Detalle vigente")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url])=>String(url).includes("/narrative-relationships/"))).toBe(false);
    fireEvent.click(screen.getByRole("button",{name:"Ver historial"}));
    expect(await screen.findByText("Revisión 2 · Actual")).toBeTruthy();
    expect(screen.getByText("Revisión 1 · Anterior")).toBeTruthy();
    expect(screen.getByText("Relación actualizada")).toBeTruthy();
    expect(screen.getByText(/no valores anteriores/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url])=>String(url).includes("/narrative-relationships/")).length).toBe(1);
    fireEvent.click(screen.getByRole("button",{name:"Volver al detalle vigente"}));
    expect(screen.queryByRole("region",{name:"Historial de la relación"})).toBeNull();
    expect(screen.getByText("Detalle vigente")).toBeTruthy();
    expect(fetchMock.mock.calls.every(([,init])=>!init?.method||init.method==="GET")).toBe(true);
  });

  it("opens the explicit family tree, navigates to a relative and returns without writing", async()=>{
    const a=identity("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","Personaje A"),b=identity("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","Personaje B");
    const parentType={relationshipTypeId:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",projectId:"fixture",name:"Padre adoptivo de",category:"CUSTOM",compatibleIdentityTypes:[],directionality:"DIRECTED",genealogySemantics:{kind:"PARENTAGE",sourceRole:"PARENT"},aliases:[],status:"ACTIVE",origin:"USER",revision:1} as unknown as RelationshipTypeDefinition;
    const parentage={relationshipId:"dddddddd-dddd-4ddd-8ddd-dddddddddddd",projectId:"fixture",workIds:[],relationshipTypeId:parentType.relationshipTypeId,participants:[{identityId:a.identityId,role:"Progenitor"},{identityId:b.identityId,role:"Hijo"}],direction:"DIRECTED",period:{label:"Etapa 1"},description:"Vínculo registrado",evidenceRefs:[],provenance:[],origin:"MANUAL",editorialStatus:"REVIEWED",canonFactIds:[],revision:1,createdAt:"2026-10-19T00:00:00.000Z",updatedAt:"2026-10-19T00:00:00.000Z",history:[]} as unknown as NarrativeRelationship;
    const fetchMock=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{expect(!init?.method||init.method==="GET").toBe(true);const url=String(input);const data=url.endsWith("/narrative-relationship-types")?[parentType]:url.endsWith("/narrative-identities")?[a,b]:url.includes("/narrative-identities/")?[parentage]:[];return new Response(JSON.stringify({data}),{status:200});});
    vi.stubGlobal("fetch",fetchMock);
    render(<BibleWikiWorkspace sessionId="tree-session" stableProjectId="tree-project" mode="READ_ONLY" bible={null} notes={[]} onRefresh={async()=>undefined} onManageIdentity={vi.fn()}/>);
    expect(await screen.findByRole("heading",{name:"Personaje A"})).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Árbol familiar"}));
    expect(await screen.findByRole("group",{name:"Árbol familiar interactivo de Personaje A"})).toBeTruthy();
    expect(screen.getAllByText("Filiación").length).toBeGreaterThan(0);expect(screen.getByText("Periodo: Etapa 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Centrar árbol y abrir ficha de Personaje B, Personaje"}));
    expect(await screen.findByRole("heading",{name:"Personaje B"})).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Volver a Personaje A"}));
    expect(await screen.findByRole("heading",{name:"Personaje A"})).toBeTruthy();
    expect(fetchMock.mock.calls.every(([,init])=>!init?.method||init.method==="GET")).toBe(true);
  });

  it("restores the selected identity when the same project receives a new session", async () => {
    const a = identity("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Identidad A");
    const b = identity("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Identidad B");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const data = url.endsWith("/narrative-relationship-types") ? [] : url.endsWith("/narrative-identities") ? [a,b] : [];
      return new Response(JSON.stringify({ data }), { status:200 });
    }));
    const props = { stableProjectId:"stable-project", mode:"READ_ONLY" as const, bible:null, notes:[], onRefresh:async()=>undefined, onManageIdentity:vi.fn() };
    const first = render(<BibleWikiWorkspace sessionId="session-one" {...props} />);
    expect(await screen.findByRole("heading", { name:"Identidad A" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name:/Identidad B/ }));
    expect(await screen.findByRole("heading", { name:"Identidad B" })).toBeTruthy();
    first.unmount();
    render(<BibleWikiWorkspace sessionId="session-two" {...props} />);
    expect(await screen.findByRole("heading", { name:"Identidad B" })).toBeTruthy();
  });

  it("offers author-defined editorial sections in READ_WRITE", async () => {
    const place=identity("11111111-1111-4111-8111-111111111111","Lugar de prueba");
    const fetchMock=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      void init;
      const url=String(input);const data=url.endsWith("/narrative-relationship-types")?[]:url.endsWith("/narrative-identities")?[place]:[];
      return new Response(JSON.stringify({data}),{status:200});
    });
    vi.stubGlobal("fetch",fetchMock);
    render(<BibleWikiWorkspace sessionId="write-session" stableProjectId="write-project" mode="READ_WRITE" bible={null} notes={[]} onRefresh={async()=>undefined} onManageIdentity={vi.fn()} />);
    expect(await screen.findByRole("heading",{name:"Lugar de prueba"})).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Añadir sección"}));
    fireEvent.change(screen.getByLabelText("Título de sección"),{target:{value:"Cultura local"}});
    fireEvent.change(screen.getByLabelText("Contenido editorial"),{target:{value:"Texto editorial de fixture."}});
    fireEvent.click(screen.getByRole("button",{name:"Guardar sección"}));
    await waitFor(()=>expect(fetchMock.mock.calls.some(([url,init])=>String(url).endsWith("/bible/notes")&&init?.method==="POST")).toBe(true));
    const call=fetchMock.mock.calls.find(([url,init])=>String(url).endsWith("/bible/notes")&&init?.method==="POST")!;
    expect(JSON.parse(String(call[1]?.body))).toMatchObject({scope:"ENTITY",entityId:place.identityId,sectionTitle:"Cultura local",text:"Texto editorial de fixture."});
  });

  it("renders stored custom sections in order and exposes no write controls in READ_ONLY", async () => {
    const place=identity("33333333-3333-4333-8333-333333333333","Lugar documentado");
    const notes=[{noteId:"BN_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",scope:"ENTITY" as const,entityId:place.identityId,text:"Relato del valle.",createdAt:"2026-10-19T00:00:00.000Z",updatedAt:"2026-10-19T00:00:00.000Z",editorialSection:{title:"Historia local",order:0,revision:2,provenance:["USER_AUTHORED"]}},{noteId:"BN_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",scope:"ENTITY" as const,entityId:place.identityId,text:"Costumbres y celebraciones.",createdAt:"2026-10-19T00:00:00.000Z",updatedAt:"2026-10-19T00:00:00.000Z",editorialSection:{title:"Cultura propia",order:1,revision:1,provenance:["USER_AUTHORED"]}}];
    vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL)=>{const url=String(input);return new Response(JSON.stringify({data:url.endsWith("/narrative-relationship-types")?[]:url.endsWith("/narrative-identities")?[place]:[]}),{status:200});}));
    render(<BibleWikiWorkspace sessionId="read-session" stableProjectId="read-project" mode="READ_ONLY" bible={null} notes={notes} onRefresh={async()=>undefined} onManageIdentity={vi.fn()} />);
    expect(await screen.findByRole("heading",{name:"Lugar documentado"})).toBeTruthy();
    expect(screen.getByRole("heading",{name:"Historia local"})).toBeTruthy();expect(screen.getByRole("heading",{name:"Cultura propia"})).toBeTruthy();
    expect(screen.getByText("Relato del valle.")).toBeTruthy();expect(screen.getByText("Costumbres y celebraciones.")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"Añadir sección"})).toBeNull();expect(screen.queryByRole("button",{name:"Editar sección"})).toBeNull();
  });
});
