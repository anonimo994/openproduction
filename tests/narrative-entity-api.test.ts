import { afterEach, describe, expect, it } from "vitest";
import { VertoriaApplicationApi } from "../apps/server/src/application-api.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots:string[]=[];
afterEach(async()=>Promise.all(roots.splice(0).map(removeFixtureCopy)));

describe("M3B entity extraction API",()=>{
  it("requires the local token for reads and rejects extraction, review and correction in READ_ONLY",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const api=new VertoriaApplicationApi({token:"entity-test-token",recentProjectsStore:{record:async()=>undefined,list:async()=>[],remove:async()=>false,last:async()=>null}});
    try{
      const opened=await api.handle({method:"POST",url:"/api/v1/projects/open",headers:{host:"localhost","x-vertoria-token":"entity-test-token"},body:{projectRoot:root,mode:"READ_ONLY"}});const session=(opened.body.data as {session_id:string}).session_id;
      const noToken=await api.handle({method:"GET",url:`/api/v1/projects/${session}/entity-extraction`,headers:{host:"localhost"}});const read=await api.handle({method:"GET",url:`/api/v1/projects/${session}/entity-extraction`,headers:{host:"localhost","x-vertoria-token":"entity-test-token"}});const extract=await api.handle({method:"POST",url:`/api/v1/projects/${session}/entity-extraction`,headers:{host:"localhost","x-vertoria-token":"entity-test-token"},body:{}});const review=await api.handle({method:"POST",url:`/api/v1/projects/${session}/entity-extraction/candidates/EC_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/review`,headers:{host:"localhost","x-vertoria-token":"entity-test-token"},body:{decision:"ACCEPTED"}});const correction=await api.handle({method:"PATCH",url:`/api/v1/projects/${session}/entity-extraction/candidates/EC_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,headers:{host:"localhost","x-vertoria-token":"entity-test-token"},body:{displayName:"Mateo"}});const merge=await api.handle({method:"POST",url:`/api/v1/projects/${session}/entity-extraction/candidates/EC_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/same-entity`,headers:{host:"localhost","x-vertoria-token":"entity-test-token"},body:{targetEntityId:"123e4567-e89b-42d3-a456-426614174000"}});const mention=await api.handle({method:"POST",url:`/api/v1/projects/${session}/entity-extraction/candidates/EC_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/mentions/EM_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,headers:{host:"localhost","x-vertoria-token":"entity-test-token"},body:{disposition:"NOT_ENTITY_USE"}});const entity=await api.handle({method:"PATCH",url:`/api/v1/projects/${session}/entity-extraction/entities/123e4567-e89b-42d3-a456-426614174000`,headers:{host:"localhost","x-vertoria-token":"entity-test-token"},body:{type:"POWER_ABILITY"}});
      expect(noToken.statusCode).toBe(401);expect(read.statusCode).toBe(200);expect((read.body.data as {status:string}).status).toBe("NOT_EXTRACTED");expect(extract.statusCode).toBe(403);expect(review.statusCode).toBe(403);expect(correction.statusCode).toBe(403);expect(merge.statusCode).toBe(403);expect(mention.statusCode).toBe(403);expect(entity.statusCode).toBe(403);
    }finally{await api.close();}
  });
});
