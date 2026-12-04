// Pure inert UTF-8 DATA only, not authentic catalog/SDK/Goal/read permission.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pageGoalNativeEvidenceData, GOAL_NATIVE_EVIDENCE_PAGE_BYTES } from "../../.tmp/unit/goal-native-evidence-page.js";
const sha=text=>createHash("sha256").update(Buffer.from(text)).digest("hex");
test("long DATA pages retain exact bytes, total hash, continuation and explicit EOF",()=>{
 const text="DATA ".repeat(2000)+"END", pages=[];let offset=0;
 do{const page=pageGoalNativeEvidenceData(text,offset);pages.push(page);assert.equal(page.offset,offset);assert.equal(page.sha256,sha(text));assert.equal(page.totalBytes,Buffer.byteLength(text));assert.ok(page.bytes<=GOAL_NATIVE_EVIDENCE_PAGE_BYTES);assert.equal(page.bytes,Buffer.byteLength(page.text));offset=page.nextOffset;if(page.eof)break;}while(true);
 assert.equal(pages.map(p=>p.text).join(""),text);assert.equal(offset,Buffer.byteLength(text));assert.equal(pages.at(-1).eof,true);
});
test("UTF-8 scalar at a page edge is wholly deferred with no byte skipped",()=>{
 const text="a".repeat(2047)+"🙂漢e", first=pageGoalNativeEvidenceData(text,0);
 assert.equal(first.bytes,2047);assert.equal(first.nextOffset,2047);assert.equal(first.eof,false);
 const second=pageGoalNativeEvidenceData(text,first.nextOffset);
 assert.equal(second.text,"🙂漢e");assert.equal(first.text+second.text,text);assert.equal(second.eof,true);
 for(const offset of [2048,2049,2050,2052,2053])assert.throws(()=>pageGoalNativeEvidenceData(text,offset),/splits/);
});
test("page serialization remains within existing 16KiB SDK content bound even for controls",()=>{
 const text="\0\u0001\n\r\t\"\\".repeat(1000), first=pageGoalNativeEvidenceData(text,0);
 assert.ok(Buffer.byteLength(JSON.stringify(first))<16384);assert.equal(first.bytes,2048);
 const security='{"apiKey":"INERT-NOT-CREDENTIAL","headers":{"constructor":"DATA"},"cause":"unchanged"}';
 assert.equal(pageGoalNativeEvidenceData(security,0).text,security);
});
test("invalid byte offsets and split scalars refuse instead of rounding or skipping",()=>{
 for(const offset of [-1,-0,0.5,NaN,Infinity,2,Number.MAX_SAFE_INTEGER])assert.throws(()=>pageGoalNativeEvidenceData("a",offset));
 assert.throws(()=>pageGoalNativeEvidenceData("🙂",1),/splits/);
});
test("nonprimitive and malformed UTF-16 DATA cannot coerce or lose bytes",()=>{
 let effects=0;const hostile={toString(){effects++;return"bad";}};
 assert.throws(()=>pageGoalNativeEvidenceData(hostile,0));assert.throws(()=>pageGoalNativeEvidenceData("data",hostile));
 assert.equal(effects,0);
 for(const text of ["\ud800","\udfff","a\ud800b"])assert.throws(()=>pageGoalNativeEvidenceData(text,0),/lossless/);
});
test("empty record and exact end return immutable explicit EOF, never source authority",()=>{
 for(const text of ["","🙂"]){
  const page=pageGoalNativeEvidenceData(text,Buffer.byteLength(text));
  assert.ok(Object.isFrozen(page));assert.equal(page.eof,true);assert.equal(page.text,"");assert.equal(page.bytes,0);assert.equal(page.nextOffset,Buffer.byteLength(text));
  assert.throws(()=>{page.offset=1;},TypeError);assert.equal(Object.hasOwn(page,"permission"),false);
 }
});
