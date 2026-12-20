"use strict";
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {runInNewContext} = require("node:vm");
class Element {
  constructor() {
    this.children = []; this.attrs = {}; this.listeners = {}; this.dataset = {};
    this.classList = {toggle() {},add() {}}; this.style = {setProperty(){},removeProperty(){}};
    this.value = ""; this.lastChild = {textContent:""};
  }
  set textContent(value) { this._text = value; }
  get textContent() { return this._text ?? this.children.map(node=>node.textContent).join(""); }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  setAttribute(name, value) { this.attrs[name] = value; }
  append(...children) { this.children.push(...children); }
  prepend(...children) { this.children.unshift(...children); }
  replaceChildren(...children) { this.children = children; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  focus() {}
  blur() {}
}
async function test(fail, queue = false) {
  const elems = new Map();
  const el = (key) => { if (!elems.has(key)) elems.set(key,new Element()); return elems.get(key); };
  let settle = null, sends = 0;
  const sent = [];
  const json = (data, ok=true) => ({type:"basic",status:ok?200:502,ok,json:async () => data});
  const fetch = (path, request) => {
    if (path === "./status") return Promise.resolve(json({demo:false,history:true,local_enabled:false}));
    if (path === "./models/choices") return Promise.resolve(json({cloud:[],local:[]}));
    if (path === "./chats/list") return Promise.resolve(json({chats:[]}));
    assert.equal(path, "./chats/send");
    sends++;
    sent.push(JSON.parse(request.body));
    return new Promise(resolve => { settle = resolve; });
  };
  runInNewContext(readFileSync("static/app.js","utf8"),{
    TextEncoder, document:{getElementById:el,querySelector:el,querySelectorAll:()=>[],
      documentElement:el("documentElement"),addEventListener(){},createElement:(tag)=>Object.assign(new Element(),{tag}),createElementNS:()=>new Element(),createTextNode:(textContent)=>({textContent})},
    window:{addEventListener(){}},navigator:{},matchMedia:()=>({matches:false,addEventListener(){}}),
    localStorage:{getItem:()=>null},fetch,setTimeout,clearTimeout,setInterval:()=>0
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(el("app-clock").textContent,/\p{Nd}/u);
  assert.equal(el("app-clock").hidden,false);
  el("clock-show").checked = false;
  el("clock-show").listeners.change();
  assert.equal(el("app-clock").hidden,true);
  el("glass").value = "solid";
  el("glass").listeners.change();
  assert.equal(el("documentElement").dataset.glass,"solid");
  el("reset-preferences").listeners.click();
  assert.equal(el("documentElement").dataset.glass,"clear");
  assert.equal(el("app-clock").hidden,false);
  el("prompt").value = "טיוטה בטאב הראשון";
  el("add-chat-tab").listeners.click();
  assert.equal(el("chat-tabs").children.length,2);
  assert.equal(el("prompt").value,"");
  el("chat-tabs").children[0].children[0].listeners.click();
  assert.equal(el("prompt").value,"טיוטה בטאב הראשון");
  el("chat-tabs").children[1].children[1].listeners.click();
  assert.equal(el("chat-tabs").children.length,1);
  assert.equal(el("prompt").value,"טיוטה בטאב הראשון");
  el("prompt").value = "שלום, זו בדיקה";
  const submit = () => el("composer").listeners.submit({preventDefault(){}});
  submit();
  submit();
  assert.equal(sends,1);
  assert.equal(el("prompt").value, "");
  const typing = el("chat").children.find(node => node.className === "typing-indicator");
  assert.equal(typing.attrs.role,"status");
  assert.equal(typing.children.filter(node => node.className === "typing-dot").length,3);
  assert.ok(el("chat").children.some(node => node.className === "msg mine"));
  assert.equal(el("send").disabled,false);
  if (queue) {
    el("prompt").value = "הודעה שנייה";
    submit();
    assert.equal(sends,1);
    assert.ok(el("chat").children.some(node => node.className === "msg mine queued-message"));
  }
  settle(fail ? json({error:"provider"},false) : json({id:"id",answer:"## Example\n> Quoted\n- One `inline-code`\n\n| Service | State |\n| --- | --- |\n| Web | **Up** |\n\n```html\n<img src=unsafe onerror=alert(1)>\n```"}));
  await new Promise(resolve => setImmediate(resolve));
  if (queue && !fail) {
    assert.equal(sends,2);
    assert.equal(sent[1].id,"id");
    assert.equal(sent[1].message,"הודעה שנייה");
    settle(json({id:"id",answer:"second answer"}));
    await new Promise(resolve => setImmediate(resolve));
  } else {
    assert.equal(sends,1);
  }
  assert.ok(!el("chat").children.some(node => node.className === "typing-indicator"));
  assert.equal(el("prompt").value,fail?(queue?"שלום, זו בדיקה\n\nהודעה שנייה":"שלום, זו בדיקה"):"");
  const answers = el("chat").children.filter(node=>node.className==="msg");
  assert.equal(answers.length,fail?0:queue?2:1);
  if (!fail) {
    const code = answers[0].children.find(node=>node.className==="reply-code");
    assert.equal(code.children[1].children[0].textContent,"<img src=unsafe onerror=alert(1)>");
    assert.ok(answers[0].children.some(node=>node.tag==="h3" && node.textContent==="Example"));
    assert.ok(answers[0].children.some(node=>node.tag==="blockquote" && node.textContent==="Quoted"));
    const table = answers[0].children.find(node=>node.className==="reply-table").children[0];
    assert.equal(table.children[1].children[0].children[1].children[0].tag,"strong");
    assert.equal(table.children[1].children[0].children[1].textContent,"Up");
  }
}
async function testRestore() {
  const elems = new Map();
  const el = (key) => { if (!elems.has(key)) elems.set(key,new Element()); return elems.get(key); };
  const first = "a".repeat(32), second = "b".repeat(32);
  const values = new Map([["osher-ui-tabs-v1",JSON.stringify({openai:{ids:[null,first,second],selected:2}})]]);
  const handlers = {};
  const reads = [];
  const fetch = async (path, {body}) => {
    let data;
    if (path === "./status") data = {demo:false,history:true,local_enabled:false};
    else if (path === "./models/choices") data = {cloud:[],local:[]};
    else if (path === "./chats/list") data = {chats:[]};
    else if (path === "./chats/read") {
      const {id} = JSON.parse(body);
      reads.push(id);
      data = {id,title:"A title",messages:[{role:"user",content:"Private transcript"}]};
    } else assert.fail(path);
    return {type:"basic",status:200,ok:true,json:async () => data};
  };
  runInNewContext(readFileSync("static/app.js","utf8"),{
    TextEncoder, document:{getElementById:el,querySelector:el,querySelectorAll:()=>[],
      documentElement:el("documentElement"),addEventListener(){},createElement:(tag)=>Object.assign(new Element(),{tag}),createElementNS:()=>new Element(),createTextNode:(textContent)=>({textContent})},
    window:{addEventListener(name,fn){handlers[name]=fn;}},navigator:{},
    matchMedia:()=>({matches:false,addEventListener(){}}),
    localStorage:{getItem:()=>null},sessionStorage:{getItem:(k)=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:(k)=>values.delete(k)},
    fetch,setTimeout,clearTimeout,setInterval:()=>0,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads,[second]);
  assert.equal(el("chat-tabs").children.length,3);
  assert.equal(el("chat-tabs").children[2].children[0].attrs["aria-pressed"],"true");
  assert.equal(el("chat").children[0].children[1].textContent,"Private transcript");
  await el("chat-tabs").children[1].children[0].listeners.click();
  assert.deepEqual(reads,[second,first]);
  handlers.pagehide();
  const saved = values.get("osher-ui-tabs-v1");
  assert.deepEqual(JSON.parse(saved),{openai:{ids:[null,first,second],selected:1}});
  assert.ok(!saved.includes("Private transcript") && !saved.includes("A title"));
}

async function testStopStream() {
  const elems = new Map();
  const el = (key) => { if (!elems.has(key)) elems.set(key,new Element()); return elems.get(key); };
  const json = (data) => ({type:"basic",status:200,ok:true,json:async () => data});
  let requests = 0, signalSeen;
  const fetch = async (path, opts) => {
    if (path === "./status") return json({demo:false,history:true,local_enabled:false,cloud_stream:true});
    if (path === "./chats/list") return json({chats:[]});
    assert.equal(path,"./chats/stream");
    requests++;
    signalSeen = opts.signal;
    return {type:"basic",status:200,ok:true,headers:{get:()=>"application/x-ndjson"},body:{getReader:()=>{
      let first = true;
      return {
        read: () => {
          if (first) {
            first = false;
            return Promise.resolve({value:new TextEncoder().encode('{"delta":"partial"}\n')});
          }
          return new Promise((_,reject) => opts.signal.addEventListener("abort",() => reject(Error("stopped")),{once:true}));
        },
        cancel:async()=>{},releaseLock(){},
      };
    }}};
  };
  runInNewContext(readFileSync("static/app.js","utf8"),{
    TextEncoder,TextDecoder,AbortController,document:{getElementById:el,querySelector:el,querySelectorAll:()=>[],
      documentElement:el("documentElement"),addEventListener(){},createElement:()=>new Element(),createElementNS:()=>new Element(),createTextNode:(textContent)=>({textContent})},
    window:{addEventListener(){}},navigator:{},matchMedia:()=>({matches:false,addEventListener(){}}),
    localStorage:{getItem:()=>null},fetch,setTimeout,clearTimeout,setInterval:()=>0
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(el("stop-waiting").hidden,true);
  const submit = () => el("composer").listeners.submit({preventDefault(){}});
  el("prompt").value = "First draft";
  submit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(el("stop-waiting").hidden,false);
  el("prompt").value = "Queued draft";
  submit();
  assert.equal(requests,1);
  el("stop-waiting").listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(signalSeen.aborted,true);
  assert.equal(requests,1);
  assert.equal(el("prompt").value,"First draft\n\nQueued draft");
  assert.match(el("feedback").textContent,/Stopped waiting/);
  assert.equal(el("stop-waiting").hidden,true);
}

(async () => { await test(false); await test(true); await test(false,true); await test(true,true); await testRestore(); await testStopStream(); console.log("Typing and sequential send: success, failure and draft recovery passed."); })().catch(e=>{console.error(e);process.exitCode=1;});
