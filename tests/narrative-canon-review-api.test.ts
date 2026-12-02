import { afterEach, describe, expect, it } from "vitest";
import { VertoriaApplicationApi } from "../apps/server/src/application-api.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots:string[]=[];
afterEach(async()=>Promise.all(roots.splice(0).map(removeFixtureCopy)));

describe("M3C narrative facts API",()=>{
  it("requires the local token and rejects extraction, review, manual facts and conflict writes in READ_ONLY",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const api=new VertoriaApplicationApi({token:"m3c-test-token",recentProjectsStore:{record:async()=>undefined,list:async()=>[],remove:async()=>false,last:async()=>null}});
    try{
      const opened=await api.handle({method:"POST",url:"/api/v1/projects/open",headers:{host:"localhost","x-vertoria-token":"m3c-test-token"},body:{projectRoot:root,mode:"READ_ONLY"}});const session=(opened.body.data as {session_id:string}).session_id;
      const noToken=await api.handle({method:"GET",url:`/api/v1/projects/${session}/narrative-facts`,headers:{host:"localhost"}});
      const read=await api.handle({method:"GET",url:`/api/v1/projects/${session}/narrative-facts`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"}});
      const extract=await api.handle({method:"POST",url:`/api/v1/projects/${session}/narrative-facts`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"},body:{}});const aiWrite=await api.handle({method:"POST",url:`/api/v1/projects/${session}/narrative-facts/ai`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"},body:{confirmed:true}});
      const review=await api.handle({method:"POST",url:`/api/v1/projects/${session}/narrative-facts/candidates/NFC_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/review`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"},body:{action:"CONFIRM"}});
      const manual=await api.handle({method:"POST",url:`/api/v1/projects/${session}/narrative-facts/confirmed`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"},body:{subjectEntityId:"123e4567-e89b-42d3-a456-426614174000",predicate:"AGE",value:{type:"NUMBER",value:42}}});
      const conflict=await api.handle({method:"POST",url:`/api/v1/projects/${session}/narrative-facts/conflicts/NCF_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/resolve`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"},body:{kind:"DISMISS"}});
      const bible=await api.handle({method:"GET",url:`/api/v1/projects/${session}/bible`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"}});
      const buildBible=await api.handle({method:"POST",url:`/api/v1/projects/${session}/bible/build`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"},body:{}});
      const note=await api.handle({method:"POST",url:`/api/v1/projects/${session}/bible/notes`,headers:{host:"localhost","x-vertoria-token":"m3c-test-token"},body:{scope:"PROJECT",text:"nota"}});
      expect(noToken.statusCode).toBe(401);expect(read.statusCode).toBe(200);expect((read.body.data as {status:string}).status).toBe("NOT_EXTRACTED");expect(extract.statusCode).toBe(403);expect(aiWrite.statusCode).toBe(403);expect(review.statusCode).toBe(403);expect(manual.statusCode).toBe(403);expect(conflict.statusCode).toBe(403);expect(bible.statusCode).toBe(200);expect((bible.body.data as {status:string}).status).toBe("NOT_GENERATED");expect(buildBible.statusCode).toBe(403);expect(note.statusCode).toBe(403);
    }finally{await api.close();}
  });
});
