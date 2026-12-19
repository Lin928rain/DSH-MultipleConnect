export const marketUrl = 'https://raw.githubusercontent.com/Lin928rain/DSH-PluginMarket/main/index.json'

function unwrap(response) {
  if (!response?.ok) throw new Error(response?.error?.message || 'DSH 未返回结果，请检查连接和管理权限。')
  return response.value
}

export async function checkUpdate(ctx, pkg, add = false) {
  const market = ctx.get('remote.pluginMarket')
  if (!market) return { message: '请在「插件 → 实验性插件」开启「自定义插件索引」，再检查更新。', setup: true }
  const indexes = unwrap(await market.listIndexes())
  if (!indexes.some(entry => entry.url === marketUrl)) {
    if (!add) return { message: '首次使用需将 Lin928rain 插件市场添加到当前 Profile，三个插件共用。', setup: true, add: true }
    unwrap(await market.setIndexes([...indexes.map(entry => entry.url), marketUrl]))
  }
  const listing = unwrap(await market.search(marketUrl, {
    text: pkg.name, sort: { kind: 'index' }, offset: 0, limit: 100, refresh: true,
  }))
  const item = listing.entries.find(p => p.name === pkg.name)
  if (!item) throw new Error('索引中未找到当前插件。')
  const target = item.versions.find(v => v.version === item.defaultVersion)
  if (!target?.compatibility?.compatible) return {message:'暂无兼容当前 DSH 的正式版本。'}
  const { version, source, install } = target
  const repository = 'https://github.com/Lin928rain/' + pkg.repo
  if (!/^\d+\.\d+\.\d+$/.test(version) || source.type !== 'git' || source.url !== repository ||
      !/^[a-f0-9]{40}$/.test(source.commit) || source.path ||
      install.spec !== 'git+' + repository + '.git#' + source.commit) throw new Error('更新来源与预期仓库不一致，已停止。')
  const manager = ctx.get('remote.pluginManager')
  if (!manager) throw new Error('当前 Profile 未提供插件管理服务。')
  const bundle = unwrap(await manager.listBundles({})).find(b => b.name === pkg.name)
  if (!bundle || bundle.version !== pkg.version || item.installation.installedVersion !== pkg.version)
    return { message: '安装状态已改变，请重启 DSH 后再检查。' }
  if (bundle.update !== 'git') return { message: '当前来源不支持 Git 更新。请先备份配置，在「插件 → 发现」确认版本可用后，卸载旧包并从本市场安装一次。', setup: true }
  if (version === pkg.version) return { message: '已是最新兼容版本。' }
  if (!target.update) return { message: '市场推荐 v' + version + '，DSH 未提供原地更新。请检查安装来源和版本。' }
  return { version, spec: install.spec, message: '可更新至 v' + version + ' · ' + source.commit.slice(0, 8) + '。更新可能中断会话，请先保存工作。' }
}

export async function installUpdate(ctx, pkg, selected) {
  const latest = await checkUpdate(ctx, pkg)
  if (!selected?.spec || selected.spec !== latest.spec || selected.version !== latest.version)
    throw new Error('更新目标已变化，请重新检查。')
  const response = unwrap(await ctx.get('remote.pluginManager').updateBundle(pkg.name, latest.version, {spec: latest.spec}))
  const {result, restore} = response
  if (result.application === 'restart-required') return '已安装，请重启 DSH 生效。'
  if (result.application === 'applied') return '更新已应用，请重新打开设置。'
  const recovery = !restore ? '' : restore.application === 'applied' ? ' 已恢复旧版。'
    : restore.application === 'restart-required' ? ' 已恢复旧版，请重启 DSH。' : ' 恢复未完成，请在插件管理器检查。'
  return '更新未完成：' + (result.error?.diagnostic || result.application) + recovery
}

export function makeUpdatePanel(React, pkg) {
  const h = React.createElement
  return function Updates({ctx}) {
    const [state, set] = React.useState({})
    const lock = React.useRef(false)
    async function run(action) {
      if (lock.current) return
      lock.current = true
      set({busy:true,message:action === 'install' ? '正在通过 DSH 更新…' : '正在检查…'})
      try {
        set(action === 'install' ? {message: await installUpdate(ctx, pkg, state)} :
          await checkUpdate(ctx, pkg, action === 'add'))
      } catch (e) {
        set({message:(action === 'install' ? '请先检查已安装版本。' : '检查失败。') + String(e?.message || e).slice(0,240)})
      } finally { lock.current = false }
    }
    const button = (title, action, primary=false) => h('button',{type:'button',disabled:!!state.busy,
      onClick:()=>run(action),style:{cursor:state.busy?'wait':'pointer',border:'1px solid #8886',borderRadius:8,
        padding:'7px 12px',color:primary?'white':'inherit',background:primary?'#156b54':'transparent',fontSize:13}},title)
    return h('section',{'aria-label':'插件更新',style:{margin:'12px 0',padding:16,border:'1px solid #8884',borderRadius:12,lineHeight:1.6,fontSize:13}},
      h('div',{style:{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}},
        h('strong',{style:{fontSize:15}},'插件更新'), h('span',{style:{opacity:.75,marginRight:'auto'}},'v'+pkg.version),
        h('a',{href:'https://github.com/Lin928rain/'+pkg.repo+'/releases',target:'_blank',rel:'noreferrer',style:{color:'inherit'}},'更新日志'),
        button('检查更新','check')),
      h('div',{role:'status',style:{overflowWrap:'anywhere',marginTop:state.message?10:0}},state.message),
      state.setup && h('code',{style:{display:'block',userSelect:'all',overflowWrap:'anywhere',margin:'8px 0'}},marketUrl),
      state.add && button('添加索引并检查','add',true),
      state.spec && h('div',{style:{marginTop:10}},button('确认更新至 v'+state.version,'install',true)))
  }
}
