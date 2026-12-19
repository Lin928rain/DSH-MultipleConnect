import assert from 'node:assert/strict'
import {test} from 'node:test'
import {checkUpdate, installUpdate, marketUrl} from '../update-panel.mjs'
import pkg from '../package.json' with {type:'json'}

function fixture() {
  const repo = pkg.homepage.split('/')[4].split('#')[0]
  const plugin = {name:pkg.name,version:pkg.version,repo}
  const url = 'https://github.com/Lin928rain/' + repo
  const commit = 'a'.repeat(40)
  const target = {version:'9.8.7',source:{type:'git',url,commit},install:{spec:'git+'+url+'.git#'+commit},
    compatibility:{compatible:true},update:true}
  const bundle = {name:pkg.name,version:pkg.version,update:'git'}
  const entry = {name:pkg.name,installation:{installedVersion:pkg.version},versions:[target],defaultVersion:target.version}
  const calls = []
  const ok = value => ({ok:true,value})
  const indexes = ['https://example.org/index.json',marketUrl]
  const market = {
    listIndexes:async()=>ok(indexes.map(url=>({url}))),
    setIndexes:async urls=>{indexes.splice(0,indexes.length,...urls);return ok()},
    search:async(url,query)=>{assert.equal(url,marketUrl);assert.equal(query.refresh,true);assert.equal(query.sort.kind,'index');return ok({entries:[entry]})},
  }
  const result = {result:{application:'restart-required'}}
  const manager = {
    listBundles: async()=>ok([bundle]),
    updateBundle:async(...args)=>{calls.push(args);return ok(result)},
  }
  const ctx = {get:k=>({'remote.pluginMarket':market,'remote.pluginManager':manager})[k]}
  return {plugin,ctx,target,bundle,entry,calls,indexes,manager,result,market}
}

test('only an explicitly confirmed fixed Git target reaches the official manager',async()=>{
  const {ctx,plugin,calls,target}=fixture()
  const selected=await checkUpdate(ctx,plugin)
  assert.equal(calls.length,0)
  assert.match(await installUpdate(ctx,plugin,selected),/重启/)
  assert.deepEqual(calls,[[pkg.name,target.version,{spec:target.install.spec}]])
})

test('adding the market is explicit and keeps the other configured sources',async()=>{
  const {ctx,plugin,indexes}=fixture()
  indexes.pop()
  assert.ok((await checkUpdate(ctx,plugin)).add)
  assert.equal(indexes.length,1)
  await checkUpdate(ctx,plugin,true)
  assert.deepEqual(indexes,['https://example.org/index.json',marketUrl])
  assert.ok((await checkUpdate({get:()=>undefined},plugin)).setup)
})

test('recheck refuses changed commits, incompatible releases and non-Git installs',async()=>{
  for (const modify of [f=>{f.bundle.update=undefined},f=>{f.target.compatibility.compatible=false},
    f=>{f.target.update=false},f=>{f.target.source.url+='-copy'},f=>{f.target.install.spec+='/bad'},
    f=>{f.bundle.version='9.0.0'},f=>{f.target.source.commit='b'.repeat(40);f.target.install.spec='git+'+f.target.source.url+'.git#'+f.target.source.commit}]){
    const f=fixture()
    const selected=await checkUpdate(f.ctx,f.plugin)
    modify(f)
    await assert.rejects(installUpdate(f.ctx,f.plugin,selected))
    assert.equal(f.calls.length,0)
  }
})

test('report restoration and remote failures instead of announcing success',async()=>{
  const f=fixture()
  const selected=await checkUpdate(f.ctx,f.plugin)
  f.result.result.application='failed'
  f.result.restore={application:'applied'}
  assert.match(await installUpdate(f.ctx,f.plugin,selected),/已恢复旧版/)
  f.market.search=async()=>({ok:false,error:{message:'offline'}})
  await assert.rejects(checkUpdate(f.ctx,f.plugin),/offline/)
})
