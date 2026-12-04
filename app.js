/* SPF小鼠管家 · 手机网页版 v2
 * 与小程序共用同一个 applicationId 与同一套表（teams / team_members / shifts /
 * duty_items / duty_entries / mice / records / shift_swap_requests）。
 * 登录：邮箱验证码。数据权限由云端 RLS 按小组成员关系控制。
 */

// ---------- 云端初始化（只初始化一次） ----------
const cloud = WorkBuddyCloud.createWorkBuddyCloud({
  endpoint: 'https://mp-api.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_SHIviiQMiNqlbgpreJcoXq_nZUtx3eyuAHUiWFW66aI38EXtM229zdI',
})

// ---------- 全局状态 ----------
const TEAM_KEY = 'spf_web_team_id'
const state = {
  session: null,
  pendingOtp: null,
  tab: 'home',
  team: null,        // 当前小组对象
  myTeams: [],       // 我加入的小组
  myRole: 'member',  // owner / admin / member
  myMemberId: null,  // 我在当前小组的 team_members.id
}

// ---------- 小工具 ----------
const $ = (sel, root) => (root || document).querySelector(sel)
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel))

function esc(value) {
  if (value === null || value === undefined) return ''
  return String(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function showToast(message, ms) {
  const el = $('#toast')
  el.textContent = message
  el.classList.remove('hidden')
  clearTimeout(showToast._t)
  showToast._t = setTimeout(() => el.classList.add('hidden'), ms || 2200)
}

function setLoading(on) {
  $('#loading-screen').classList.toggle('hidden', !on)
}

function pad2(n) { return n < 10 ? '0' + n : '' + n }
function ds(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) }
function todayStr() { return ds(new Date()) }
function addDays(base, n) { const d = new Date(base.getTime()); d.setDate(d.getDate() + n); return d }
function normDate(v) {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? m[1] + '-' + m[2] + '-' + m[3] : v
}
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function periodKey(p) {
  if (!p) return ''
  if (p.indexOf('晚') >= 0) return 'period-evening'
  if (p.indexOf('夜') >= 0) return 'period-night'
  if (p.indexOf('周末') >= 0 || p.indexOf('节') >= 0) return 'period-weekend'
  return ''
}

const ROLE_TEXT = { owner: '组长', admin: '管理员', member: '组员' }
const SWAP_TEXT = {
  pending_target: '等待对方确认',
  pending_leader: '等待组长审批',
  approved: '已通过',
  rejected: '已拒绝',
  cancelled: '已取消',
}

function userName() {
  const u = (state.session && state.session.user) || {}
  return u.name || String(u.email || '').split('@')[0] || '组员'
}
function uid() {
  const u = (state.session && state.session.user) || {}
  return u.id || u.sub || null
}
function tid() { return state.team ? state.team.id : null }
function isManager() { return state.myRole === 'owner' || state.myRole === 'admin' }

// ---------- 数据层 ----------
async function rpc(fn, params) {
  const { data, error } = await cloud.database.rpc(fn, params || {})
  return { data, error }
}

async function loadContext() {
  state.myTeams = []
  state.team = null
  state.myRole = 'member'
  state.myMemberId = null
  const me = uid()
  if (!me) return

  const mine = await cloud.database.from('team_members').select('*').eq('owner_id', me)
  if (mine.error) { console.warn('[SPF] 读取成员关系失败', mine.error); return }
  const rows = Array.isArray(mine.data) ? mine.data : []
  if (rows.length === 0) return

  const teamsRes = await cloud.database.from('teams').select('id,name,description,created_at,owner_id')
  const allTeams = Array.isArray(teamsRes.data) ? teamsRes.data : []

  state.myTeams = rows.map((m) => {
    const t = allTeams.find((x) => Number(x.id) === Number(m.team_id)) || { id: m.team_id, name: '我的小组' }
    return Object.assign({}, t, { myRole: m.role, myMemberId: m.id })
  })

  const saved = Number(localStorage.getItem(TEAM_KEY) || 0)
  const picked = state.myTeams.find((t) => Number(t.id) === saved) || state.myTeams[0]
  state.team = picked
  state.myRole = picked.myRole || 'member'
  state.myMemberId = picked.myMemberId
  localStorage.setItem(TEAM_KEY, String(picked.id))
}

async function listShiftsBetween(from, to) {
  const { data, error } = await cloud.database.from('shifts').select('*')
    .eq('team_id', tid()).gte('shift_date', from).lte('shift_date', to)
    .order('shift_date', { ascending: true })
  return { data: Array.isArray(data) ? data.map((r) => (r.shift_date = normDate(r.shift_date), r)) : [], error }
}

async function listShiftsAll() {
  const { data, error } = await cloud.database.from('shifts').select('*')
    .eq('team_id', tid()).order('shift_date', { ascending: true })
  return { data: Array.isArray(data) ? data : [], error }
}

async function listMice() {
  const { data, error } = await cloud.database.from('mice').select('*').eq('team_id', tid())
  return { data: Array.isArray(data) ? data : [], error }
}

async function listRecords(limit) {
  let q = cloud.database.from('records').select('*').eq('team_id', tid())
    .order('record_date', { ascending: false }).order('created_at', { ascending: false })
  if (limit) q = q.limit(limit)
  const { data, error } = await q
  return { data: Array.isArray(data) ? data : [], error }
}

async function listDutyItems() {
  const { data, error } = await cloud.database.from('duty_items').select('*')
    .eq('team_id', tid()).eq('active', true)
    .order('sort_order', { ascending: true }).order('id', { ascending: true })
  return { data: Array.isArray(data) ? data : [], error }
}

async function listDutyEntries(date) {
  const { data, error } = await cloud.database.from('duty_entries').select('*')
    .eq('team_id', tid()).eq('entry_date', date)
  return { data: Array.isArray(data) ? data : [], error }
}

async function saveDutyEntry(payload) {
  const value = String(payload.value || '').trim()
  const note = String(payload.note || '').trim()
  const found = await cloud.database.from('duty_entries').select('id')
    .eq('team_id', tid()).eq('entry_date', payload.entry_date).eq('item_id', payload.item_id).maybeSingle()
  if (found.error) return { error: found.error }
  if (!value && !note) {
    if (found.data && found.data.id) {
      const del = await cloud.database.from('duty_entries').delete().eq('id', found.data.id)
      return { error: del.error }
    }
    return { error: null }
  }
  const row = {
    team_id: tid(), entry_date: payload.entry_date, item_id: payload.item_id,
    item_name: payload.item_name || '', value: value, note: note,
    filler_name: userName(), filler_uid: uid(), updated_at: new Date().toISOString(),
  }
  if (found.data && found.data.id) {
    const { error } = await cloud.database.from('duty_entries').update(row).eq('id', found.data.id)
    return { error: error }
  }
  const { error } = await cloud.database.from('duty_entries').insert(row)
  return { error: error }
}

async function createDutyItem(payload) {
  const items = await listDutyItems()
  const maxOrder = items.data.reduce((m, r) => Math.max(m, Number(r.sort_order) || 0), 0)
  const { error } = await cloud.database.from('duty_items').insert({
    team_id: tid(), name: String(payload.name || '').trim(), unit: String(payload.unit || '').trim(),
    sort_order: maxOrder + 10, required: true, active: true,
  })
  return { error: error }
}

async function listSwapRequests() {
  const { data, error } = await cloud.database.from('shift_swap_requests').select('*')
    .eq('team_id', tid()).order('created_at', { ascending: false })
  return { data: Array.isArray(data) ? data : [], error }
}

async function listTeamMembers() {
  const { data, error } = await cloud.database.from('team_members').select('*')
    .eq('team_id', tid()).order('joined_at', { ascending: true })
  return { data: Array.isArray(data) ? data : [], error }
}

async function createTeam(name, ownerName) {
  const code = genInviteCode()
  const { data, error } = await cloud.database.from('teams')
    .insert({ name: name, description: null, invite_code: code })
    .select('id,name,description,created_at,owner_id')
  if (error) return { error: error }
  const team = Array.isArray(data) && data.length ? data[0] : null
  if (!team) return { error: { message: '创建失败，请重试' } }
  const member = await cloud.database.from('team_members')
    .insert({ team_id: team.id, display_name: ownerName || '', role: 'owner' })
  return { team: team, error: member.error }
}

function genInviteCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let i = 0; i < 8; i++) out += chars[Math.floor(Math.random() * chars.length)]
  return out
}

async function joinTeam(code) {
  const { data, error } = await rpc('join_team_by_code', { p_code: String(code || '').trim().toUpperCase(), p_display_name: userName() })
  if (error) {
    const msg = String(error.message || '')
    if (msg.indexOf('已在该小组') >= 0) return { error: { message: '你已在该小组中' } }
    if (msg.indexOf('邀请码无效') >= 0) return { error: { message: '邀请码无效，请向组长核对' } }
    if (msg.indexOf('请输入邀请码') >= 0) return { error: { message: '请输入邀请码' } }
    return { error: { message: msg || '加入失败，请重试' } }
  }
  return { data: data, error: null }
}

async function leaveTeam() {
  const { error } = await rpc('leave_team', { p_team_id: Number(tid()) })
  if (error) {
    const msg = String(error.message || '')
    if (msg.indexOf('组长不能直接退出') >= 0) return { error: { message: '组长不能直接退出，请先把组长转让给组员' } }
    return { error: { message: msg || '退出失败，请重试' } }
  }
  return { error: null }
}

// ---------- 认证 ----------
async function restoreAuth() {
  const { data, error } = await cloud.auth.getSession()
  if (error || !data || !data.session) return null
  return data.session
}

async function sendEmailCode() {
  const email = $('#login-email').value.trim()
  const msg = $('#login-msg')
  msg.textContent = ''
  msg.style.color = ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    msg.textContent = '请输入正确的邮箱地址'
    return
  }
  const btn = $('#send-code-btn')
  btn.disabled = true
  btn.textContent = '发送中'
  const sent = await cloud.auth.sendOtp({ email: email })
  if (sent.error) {
    msg.textContent = sent.error.message || '验证码发送失败'
    btn.disabled = false
    btn.textContent = '获取验证码'
    return
  }
  state.pendingOtp = {
    email: email,
    verificationId: sent.data.verificationId,
    isExistingUser: sent.data.isExistingUser,
  }
  let left = 60
  btn.textContent = left + ' 秒后重发'
  const timer = setInterval(() => {
    left -= 1
    if (left <= 0) {
      clearInterval(timer)
      btn.disabled = false
      btn.textContent = '重新获取'
    } else {
      btn.textContent = left + ' 秒后重发'
    }
  }, 1000)
  msg.style.color = 'var(--primary)'
  msg.textContent = '验证码已发送，请查收邮件（含垃圾箱）'
  setTimeout(() => { msg.style.color = '' }, 3000)
}

async function submitEmailOtp(event) {
  event.preventDefault()
  const email = $('#login-email').value.trim()
  const token = $('#login-code').value.trim()
  const msg = $('#login-msg')
  msg.textContent = ''
  msg.style.color = ''
  const pending = state.pendingOtp
  if (!pending || pending.email !== email) { msg.textContent = '请先获取该邮箱的验证码'; return }
  if (!token) { msg.textContent = '请输入验证码'; return }
  const btn = $('#login-submit')
  btn.disabled = true
  btn.textContent = '登录中'
  const done = await cloud.auth.verifyOtp({
    email: pending.email,
    verificationId: pending.verificationId,
    isExistingUser: pending.isExistingUser,
    token: token,
  })
  btn.disabled = false
  btn.textContent = '登录 / 注册'
  if (done.error) { msg.textContent = done.error.message || '登录失败，请检查验证码'; return }
  state.pendingOtp = null
  const { data } = await cloud.auth.getSession()
  state.session = data && data.session ? data.session : null
  if (!state.session) { msg.textContent = '登录状态获取失败，请重试'; return }
  await enterApp()
}

async function logout() {
  const { error } = await cloud.auth.signOut()
  if (error) { showToast(error.message || '退出失败'); return }
  state.session = null
  localStorage.removeItem(TEAM_KEY)
  location.hash = ''
  enterLogin()
}

function enterLogin() {
  $('#app-view').classList.add('hidden')
  $('#login-view').classList.remove('hidden')
}

async function enterApp() {
  $('#login-view').classList.add('hidden')
  $('#app-view').classList.remove('hidden')
  const user = state.session.user || {}
  $('#user-chip').textContent = user.name || String(user.email || '').split('@')[0] || '组员'
  await loadContext()
  route()
}

// ---------- 路由 ----------
const TABS = ['home', 'shift', 'record', 'mice', 'mine']
const RENDERERS = {
  home: renderHome, shift: renderShift, record: renderRecord, mice: renderMice, mine: renderMine,
}

function parseHash() {
  const raw = String(location.hash || '').replace(/^#\/?/, '')
  const [pathPart, queryPart] = raw.split('?')
  const segs = pathPart.split('/').filter(Boolean)
  const query = {}
  ;(queryPart || '').split('&').filter(Boolean).forEach((kv) => {
    const i = kv.indexOf('=')
    query[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1))
  })
  return { segs: segs, query: query }
}

async function route() {
  const { segs, query } = parseHash()
  const head = segs[0] || 'home'
  const main = $('#main-content')
  const isTab = TABS.includes(head)
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === head))
  if (isTab) state.tab = head

  main.innerHTML = '<div class="empty">加载中…</div>'
  main.scrollTop = 0
  window.scrollTo(0, 0)

  try {
    if (head === 'edit') { await renderEdit(segs[1], segs[2] ? Number(segs[2]) : null, main); return }
    if (!state.team && head !== 'team') { await renderNoTeam(main); return }
    if (head === 'fill') { await renderFill(main); return }
    if (head === 'swap') { await renderSwap(main); return }
    if (head === 'swapnew') { await renderSwapNew(main, query); return }
    if (head === 'team') { await renderTeam(main); return }
    const fn = RENDERERS[head] || renderHome
    await fn(main)
  } catch (e) {
    console.error('[SPF] render failed', e)
    main.innerHTML = '<div class="error-bar">页面加载失败：' + esc(e && e.message ? e.message : '未知错误') + '</div>'
  }
}

function go(hash) {
  const target = '#' + String(hash || 'home').replace(/^#/, '')
  if (location.hash === target) route()
  else location.hash = target
}

window.addEventListener('hashchange', route)

// ================= 无小组 =================
async function renderNoTeam(main) {
  main.innerHTML = `
    <div class="hero hero-small">
      <div class="hero-eyebrow">初始设置</div>
      <div class="hero-title">先创建一个小组</div>
      <div class="hero-date">创建后你就是组长，可设置填报项目、审批调班</div>
    </div>

    <div class="card">
      <div class="section-title">创建小组</div>
      <label class="field-label required">小组名称</label>
      <input class="field-input" id="new-team-name" placeholder="如：神经退行性疾病课题组 SPF 组">
      <label class="field-label" style="margin-top:12px">你的称呼</label>
      <input class="field-input" id="new-team-owner" placeholder="如：付清" value="${esc(userName() === '组员' ? '' : userName())}">
      <div id="team-msg" class="form-msg"></div>
      <button class="btn-primary" id="create-team-btn">创建并进入</button>
    </div>

    <div class="card">
      <div class="section-title">已有小组？用邀请码加入</div>
      <label class="field-label required">邀请码</label>
      <input class="field-input" id="join-code" placeholder="8 位邀请码，向组长索取" style="text-transform:uppercase">
      <button class="btn-primary" id="join-team-btn">加入小组</button>
    </div>
    <button class="logout-btn" id="logout-btn2">退出登录</button>
  `
  $('#create-team-btn').onclick = async () => {
    const name = $('#new-team-name').value.trim()
    const msg = $('#team-msg')
    msg.textContent = ''
    if (!name) { msg.textContent = '请填写小组名称'; return }
    const btn = $('#create-team-btn')
    btn.disabled = true
    btn.textContent = '创建中…'
    const res = await createTeam(name, $('#new-team-owner').value.trim())
    btn.disabled = false
    btn.textContent = '创建并进入'
    if (res.error) { msg.textContent = res.error.message || '创建失败，请重试'; return }
    showToast('小组已创建')
    await loadContext()
    go('home')
  }
  $('#join-team-btn').onclick = async () => {
    const code = $('#join-code').value.trim()
    const msg = $('#team-msg')
    msg.textContent = ''
    if (!code) { msg.textContent = '请输入邀请码'; return }
    const btn = $('#join-team-btn')
    btn.disabled = true
    btn.textContent = '加入中…'
    const res = await joinTeam(code)
    btn.disabled = false
    btn.textContent = '加入小组'
    if (res.error) { msg.textContent = res.error.message || '加入失败'; return }
    showToast('已加入小组')
    await loadContext()
    go('home')
  }
  $('#logout-btn2').onclick = logout
}

// ================= 总览 =================
async function renderHome(main) {
  const today = todayStr()
  const [miceRes, recordsRes, shiftsRes, itemsRes, entriesRes] = await Promise.all([
    listMice(), listRecords(200), listShiftsBetween(today, today), listDutyItems(), listDutyEntries(today),
  ])
  if (miceRes.error || shiftsRes.error) {
    main.innerHTML = '<div class="error-bar">数据加载失败，请刷新重试</div>'
    return
  }
  const alive = miceRes.data.filter((r) => r.status === '在养').length
  const todayShifts = shiftsRes.data || []
  const d = new Date()
  const recent = (recordsRes.data || []).slice(0, 5)
  const items = itemsRes.data || []
  const filled = items.filter((it) => (entriesRes.data || []).some((e) => Number(e.item_id) === Number(it.id))).length
  const myToday = todayShifts.filter((s) => (s.member_name || '').trim() === userName().trim())

  const shiftHtml = todayShifts.length
    ? todayShifts.map((s) => `
        <div class="row-item">
          <span class="period-badge ${periodKey(s.period)}">${esc(s.period)}</span>
          <div class="row-main">
            <div class="row-title">${esc(s.task)}</div>
            <div class="muted">${esc(s.member_name)}${s.room ? ' · ' + esc(s.room) : ''}</div>
          </div>
          <span class="tag ${s.status === 'planned' ? 'tag-warn' : ''}">${s.status === 'planned' ? '待完成' : '已完成'}</span>
        </div>`).join('')
    : '<div class="empty">今日暂无排班，去「排班」添加</div>'

  const recordHtml = recent.length
    ? recent.map((r) => `
        <div class="row-item">
          <span class="tag">${esc(r.category)}</span>
          <div class="row-main">
            <div class="row-title">${esc(r.title)}</div>
            <div class="muted">${esc(r.record_date)} · ${esc(r.owner_name || '组员')}</div>
          </div>
        </div>`).join('')
    : '<div class="empty">还没有记录</div>'

  const fillDone = items.length > 0 && filled >= items.length

  main.innerHTML = `
    <div class="hero">
      <div class="hero-top">
        <div>
          <div class="hero-eyebrow">${esc(state.team.name)} · ${ROLE_TEXT[state.myRole] || '组员'}</div>
          <div class="hero-title">你好，${esc(userName())}</div>
          <div class="hero-date">${today} · ${WEEK[d.getDay()]}</div>
        </div>
        <div class="hero-badge"><img src="images/mouse-mark-white.svg" alt=""></div>
      </div>
    </div>

    <div class="stats-row">
      <div class="stat-card"><div class="stat-num">${alive}</div><div class="stat-label"><img class="stat-ico" src="images/tab-mouse-on.svg" alt="">在养小鼠</div></div>
      <div class="stat-card"><div class="stat-num">${todayShifts.length}</div><div class="stat-label">今日班次</div></div>
      <div class="stat-card"><div class="stat-num">${(recordsRes.data || []).length}</div><div class="stat-label">累计记录</div></div>
    </div>

    ${items.length ? `
    <div class="fill-bar ${fillDone ? 'done' : ''}" data-go="fill">
      <div class="fb-left">
        <div class="fb-title">${fillDone ? '今日填报已完成' : '今日填报待完成'}</div>
        <div class="fb-sub">${filled} / ${items.length} 项 · ${today}</div>
      </div>
      <div class="fb-btn">${fillDone ? '查看' : '去填写'}</div>
    </div>` : `
    <div class="fill-bar" data-go="fill">
      <div class="fb-left">
        <div class="fb-title">设置值日填报项目</div>
        <div class="fb-sub">组长添加项目后，组员即可按项目填写</div>
      </div>
      <div class="fb-btn">去设置</div>
    </div>`}

    ${myToday.length ? `<div class="today-tip">今天你有 ${myToday.length} 个班次，记得完成任务并记录。</div>` : ''}

    <div class="section-title">快捷操作</div>
    <div class="quick-grid">
      <div class="quick-item" data-go="shift"><span class="quick-ico"><img src="images/tab-shift-on.svg" alt=""></span><span>排班</span></div>
      <div class="quick-item" data-go="fill"><span class="quick-ico"><img src="images/tab-record.svg" alt=""></span><span>填报</span></div>
      <div class="quick-item" data-go="swap"><span class="quick-ico">⇄</span><span>调班</span></div>
      <div class="quick-item" data-go="team"><span class="quick-ico"><img src="images/tab-mine-on.svg" alt=""></span><span>小组</span></div>
    </div>

    <div class="section-title">今日值班</div>
    <div class="card">${shiftHtml}</div>
    <div class="section-title">最近记录</div>
    <div class="card">${recordHtml}</div>
    <div class="spf-note">
      <div class="spf-note-title">SPF 合规提示</div>
      <div class="spf-note-text">进入屏障环境须完成培训与健康管理；所有操作请当班记录，异常须填写处置与随访。</div>
    </div>
  `
  $$('[data-go]', main).forEach((el) => el.addEventListener('click', () => go(el.dataset.go)))
}

// ================= 排班 =================
let shiftWeekOffset = 0
function mondayOf(d) {
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const day = date.getDay()
  date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day))
  return date
}

async function renderShift(main) {
  const monday = mondayOf(new Date())
  monday.setDate(monday.getDate() + shiftWeekOffset * 7)
  const sunday = addDays(monday, 6)
  const start = ds(monday), end = ds(sunday)
  const label = (monday.getMonth() + 1) + '月' + monday.getDate() + '日 - ' + (sunday.getMonth() + 1) + '月' + sunday.getDate() + '日'

  const { data, error } = await listShiftsBetween(start, end)
  if (error) { main.innerHTML = '<div class="error-bar">排班加载失败，请重试</div>'; return }

  const groups = {}
  data.forEach((row) => {
    const key = normDate(row.shift_date) || '未定日期'
    if (!groups[key]) groups[key] = []
    groups[key].push(row)
  })
  const me = userName().trim()
  const body = Object.keys(groups).sort().map((date) => {
    const dd = new Date(date + 'T00:00:00')
    const items = groups[date].map((r) => {
      const isMine = (r.member_name || '').trim() === me
      return `
      <div class="card shift-card ${isMine ? 'is-mine' : ''}" data-id="${r.id}">
        <div class="shift-top">
          <span class="period-badge ${periodKey(r.period)}">${esc(r.period)}</span>
          <span class="tag ${r.status === 'planned' ? 'tag-warn' : ''}">${r.status === 'planned' ? '待完成' : '已完成'}</span>
        </div>
        <div class="shift-task-text">${esc(r.task)}</div>
        <div class="muted"><span class="member-strong">${esc(r.member_name)}</span>${r.room ? ' · ' + esc(r.room) : ''}</div>
        ${r.note ? '<div class="shift-note">' + esc(r.note) + '</div>' : ''}
        ${isMine ? `<div class="shift-actions"><button class="mini-btn" data-swap="${r.id}" type="button">申请换班</button></div>` : ''}
      </div>`
    }).join('')
    return `<div class="day-group">
      <div class="day-header"><span class="day-date">${dd.getMonth() + 1}月${dd.getDate()}日 ${WEEK[dd.getDay()]}</span><span class="day-count">${groups[date].length} 班</span></div>
      ${items}
    </div>`
  }).join('')

  main.innerHTML = `
    <div class="week-bar">
      <div class="week-arrow" id="prev-week">‹</div>
      <div class="week-label">${label}</div>
      <div class="week-arrow" id="next-week">›</div>
      <div class="week-today" id="this-week">本周</div>
    </div>
    ${body || '<div class="card empty">本周暂无排班，点右下角添加</div>'}
    <button class="fab" id="add-shift">+</button>
  `
  $('#prev-week').onclick = () => { shiftWeekOffset--; route() }
  $('#next-week').onclick = () => { shiftWeekOffset++; route() }
  $('#this-week').onclick = () => { shiftWeekOffset = 0; route() }
  $('#add-shift').onclick = () => go('edit/shift')
  $$('.shift-card', main).forEach((el) => el.addEventListener('click', (e) => {
    if (e.target.closest('[data-swap]')) return
    go('edit/shift/' + el.dataset.id)
  }))
  $$('[data-swap]', main).forEach((el) => el.addEventListener('click', (e) => {
    e.stopPropagation()
    go('swapnew?shift=' + el.dataset.swap)
  }))
}

// ================= 记录 =================
let recordFilter = '全部'
const RECORD_CATEGORIES = ['全部', '饲喂饮水', '换笼垫料', '健康观察', '给药处理', '消毒灭菌', '环境监测', '异常事件', '死亡', '其他']

async function renderRecord(main) {
  const all = await listRecords(100)
  if (all.error) { main.innerHTML = '<div class="error-bar">记录加载失败，请重试</div>'; return }
  const rows = recordFilter === '全部' ? all.data : all.data.filter((r) => r.category === recordFilter)
  const chips = RECORD_CATEGORIES.map((s) => `<div class="filter-chip ${recordFilter === s ? 'active' : ''}" data-cat="${s}">${s}</div>`).join('')
  const list = rows.map((r) => `
    <div class="card record-card" data-id="${r.id}">
      <div class="record-head">
        <span class="tag ${r.category === '异常事件' || r.category === '死亡' ? 'tag-danger' : ''}">${esc(r.category)}</span>
        <span class="record-date">${esc(r.record_date)}</span>
      </div>
      <div class="record-title-text">${esc(r.title)}</div>
      ${(r.mouse_code || r.cage_no || r.room) ? `<div class="record-tags">${r.mouse_code ? '小鼠 ' + esc(r.mouse_code) : ''}${r.cage_no ? ' · 笼位 ' + esc(r.cage_no) : ''}${r.room ? ' · ' + esc(r.room) : ''}</div>` : ''}
      ${r.detail ? `<div class="record-detail">${esc(r.detail)}</div>` : ''}
      ${r.abnormal ? `<div class="abnormal-box">
        <div class="abnormal-line"><span class="abnormal-key">异常</span>${esc(r.abnormal)}</div>
        ${r.action_taken ? `<div class="abnormal-line"><span class="abnormal-key">处置</span>${esc(r.action_taken)}</div>` : ''}
        ${r.follow_up ? `<div class="abnormal-line"><span class="abnormal-key">随访</span>${esc(r.follow_up)}</div>` : ''}
      </div>` : ''}
      <div class="record-foot">记录人：${esc(r.owner_name || '组员')}</div>
    </div>`).join('')

  main.innerHTML = `
    <div class="filter-bar">${chips}</div>
    ${list || '<div class="card empty">暂无记录，点右下角新增</div>'}
    <button class="fab" id="add-record">+</button>
  `
  $$('.filter-chip', main).forEach((el) => el.addEventListener('click', () => { recordFilter = el.dataset.cat; route() }))
  $('#add-record').onclick = () => go('edit/record')
  $$('.record-card', main).forEach((el) => el.addEventListener('click', () => go('edit/record/' + el.dataset.id)))
}

// ================= 小鼠 =================
let miceFilter = '全部'
const MICE_STATUSES = ['全部', '在养', '已处置', '死亡', '转出', '其他']

async function renderMice(main) {
  const all = await listMice()
  if (all.error) { main.innerHTML = '<div class="error-bar">小鼠档案加载失败，请重试</div>'; return }
  const rows = (miceFilter === '全部' ? all.data : all.data.filter((r) => r.status === miceFilter))
    .sort((a, b) => String(a.cage_no || '').localeCompare(String(b.cage_no || '')))
  const chips = MICE_STATUSES.map((s) => `<div class="filter-chip ${miceFilter === s ? 'active' : ''}" data-status="${s}">${s}</div>`).join('')
  const list = rows.map((r) => `
    <div class="card mouse-card" data-id="${r.id}">
      <div class="mouse-head">
        <div class="mouse-code">${esc(r.code)}</div>
        <span class="tag ${r.status === '在养' ? '' : 'tag-gray'}">${esc(r.status)}</span>
      </div>
      <div class="mouse-info">
        ${r.strain ? `<div class="info-line"><span class="info-key">品系</span>${esc(r.strain)}</div>` : ''}
        ${r.sex ? `<div class="info-line"><span class="info-key">性别</span>${esc(r.sex)}</div>` : ''}
        ${r.cage_no ? `<div class="info-line"><span class="info-key">笼位</span>${esc(r.cage_no)}${r.room ? ' · ' + esc(r.room) : ''}</div>` : ''}
        ${r.source ? `<div class="info-line"><span class="info-key">来源</span>${esc(r.source)}</div>` : ''}
        ${r.genotype ? `<div class="info-line"><span class="info-key">基因型</span>${esc(r.genotype)}</div>` : ''}
      </div>
      <div class="mouse-foot">录入：${esc(r.owner_name || '组员')}</div>
    </div>`).join('')

  main.innerHTML = `
    <div class="filter-bar">${chips}</div>
    ${list || `<div class="card empty-card"><img class="empty-ico" src="images/mouse-mark.svg" alt=""><div>没有符合条件的小鼠，点右下角录入</div></div>`}
    <button class="fab" id="add-mice">+</button>
  `
  $$('.filter-chip', main).forEach((el) => el.addEventListener('click', () => { miceFilter = el.dataset.status; route() }))
  $('#add-mice').onclick = () => go('edit/mice')
  $$('.mouse-card', main).forEach((el) => el.addEventListener('click', () => go('edit/mice/' + el.dataset.id)))
}

// ================= 值日填报 =================
let fillDate = null

async function renderFill(main) {
  const date = fillDate || todayStr()
  const [itemsRes, entriesRes] = await Promise.all([listDutyItems(), listDutyEntries(date)])
  if (itemsRes.error) { main.innerHTML = '<div class="error-bar">填报项目加载失败，请重试</div>'; return }
  const items = itemsRes.data
  const entries = entriesRes.data || []
  const byItem = {}
  entries.forEach((e) => { byItem[Number(e.item_id)] = e })
  const filled = items.filter((it) => byItem[Number(it.id)]).length

  const rows = items.map((it) => {
    const e = byItem[Number(it.id)] || {}
    return `
      <div class="fill-row" data-item="${it.id}" data-name="${esc(it.name)}">
        <div class="fill-label">${esc(it.name)}${it.unit ? `<span class="fill-unit">（${esc(it.unit)}）</span>` : ''}</div>
        <div class="fill-inputs">
          <input class="field-input fill-value" placeholder="填写数值 / 情况" value="${esc(e.value || '')}">
          <input class="field-input fill-note" placeholder="备注（选填）" value="${esc(e.note || '')}">
        </div>
        ${e.filler_name ? `<div class="fill-meta">${esc(e.filler_name)} 更新于 ${esc(String(e.updated_at || '').replace('T', ' ').slice(0, 16))}</div>` : ''}
      </div>`
  }).join('')

  main.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">值日填报</div>
        <div class="page-sub">${date} · ${filled} / ${items.length} 项已填</div>
      </div>
      <input class="date-picker" type="date" id="fill-date" value="${date}">
    </div>
    ${items.length ? `
      <div class="card fill-card">${rows}</div>
      <button class="btn-primary" id="save-fill">保存填报</button>
      <div class="hint">留空的项会被视为未填写；同一项目重复保存会覆盖。</div>
    ` : `
      <div class="card empty-card">
        <img class="empty-ico" src="images/mouse-mark.svg" alt="">
        <div>小组还没有设置填报项目${isManager() ? '，在下面添加第一项' : '，请让组长添加'}</div>
      </div>
    `}
    ${isManager() ? `
      <div class="card">
        <div class="section-title">添加填报项目（组长）</div>
        <div class="form-row">
          <div class="field"><label class="field-label">项目名称</label><input class="field-input" id="item-name" placeholder="如：饮水瓶更换"></div>
          <div class="field"><label class="field-label">单位</label><input class="field-input" id="item-unit" placeholder="如：瓶 / 笼"></div>
        </div>
        <button class="btn-ghost" id="add-item-btn">添加项目</button>
      </div>` : ''}
  `

  $('#fill-date').onchange = (e) => { fillDate = e.target.value; route() }
  if ($('#save-fill')) {
    $('#save-fill').onclick = async () => {
      const btn = $('#save-fill')
      btn.disabled = true
      btn.textContent = '保存中…'
      const rowsEl = $$('.fill-row', main)
      let failed = 0
      for (const el of rowsEl) {
        const res = await saveDutyEntry({
          entry_date: date,
          item_id: Number(el.dataset.item),
          item_name: el.dataset.name,
          value: $('.fill-value', el).value,
          note: $('.fill-note', el).value,
        })
        if (res.error) failed++
      }
      btn.disabled = false
      btn.textContent = '保存填报'
      if (failed) showToast(failed + ' 项保存失败')
      else { showToast('已保存'); route() }
    }
  }
  if ($('#add-item-btn')) {
    $('#add-item-btn').onclick = async () => {
      const name = $('#item-name').value.trim()
      if (!name) { showToast('请填写项目名称'); return }
      const res = await createDutyItem({ name: name, unit: $('#item-unit').value.trim() })
      if (res.error) { showToast(res.error.message || '添加失败'); return }
      showToast('已添加')
      route()
    }
  }
}

// ================= 调班 =================
async function renderSwap(main) {
  const [reqRes] = await Promise.all([listSwapRequests()])
  if (reqRes.error) { main.innerHTML = '<div class="error-bar">调班数据加载失败，请重试</div>'; return }
  const me = uid()
  const rows = reqRes.data
  const incoming = rows.filter((r) => r.target_uid === me && r.status === 'pending_target')
  const approving = rows.filter((r) => state.myRole === 'owner' && r.status === 'pending_leader')
  const mine = rows.filter((r) => r.requester_uid === me)
  const others = rows.filter((r) => r.requester_uid !== me && !(r.target_uid === me && r.status === 'pending_target'))

  const card = (r, actions) => `
    <div class="card swap-card">
      <div class="swap-top">
        <span class="tag ${r.status === 'approved' ? 'tag-ok' : (r.status === 'rejected' || r.status === 'cancelled' ? 'tag-gray' : 'tag-warn')}">${SWAP_TEXT[r.status] || r.status}</span>
        <span class="swap-date">${esc(normDate(r.shift_date))} · ${esc(r.period)}</span>
      </div>
      <div class="swap-line"><span class="swap-key">发起</span>${esc(r.requester_name || '组员')}</div>
      <div class="swap-line"><span class="swap-key">任务</span>${esc(r.task || '')}</div>
      <div class="swap-line"><span class="swap-key">对象</span>${esc(r.target_name || '')}${r.target_shift_date ? `（换 ${esc(normDate(r.target_shift_date))} 的班）` : '（顶班）'}</div>
      ${r.reason ? `<div class="swap-line"><span class="swap-key">说明</span>${esc(r.reason)}</div>` : ''}
      ${actions || ''}
    </div>`

  const incomingHtml = incoming.length
    ? incoming.map((r) => card(r, `<div class="swap-actions">
        <button class="mini-btn" data-accept="${r.id}" data-tsid="${r.target_shift_id || ''}" type="button">同意</button>
        <button class="mini-btn ghost" data-reject="${r.id}" type="button">不同意</button>
      </div>`)).join('')
    : '<div class="card empty">没有待你确认的换班</div>'

  const approvingHtml = approving.length
    ? approving.map((r) => card(r, `<div class="swap-actions">
        <button class="mini-btn" data-approve="${r.id}" type="button">通过</button>
        <button class="mini-btn ghost" data-deny="${r.id}" type="button">驳回</button>
      </div>`)).join('')
    : '<div class="card empty">没有待审批的换班</div>'

  const mineHtml = mine.length
    ? mine.map((r) => card(r, '')).join('')
    : '<div class="card empty">你还没有发起过换班</div>'

  const othersHtml = others.length
    ? others.map((r) => card(r, '')).join('')
    : '<div class="empty">暂无</div>'

  main.innerHTML = `
    <div class="page-head">
      <div>
        <div class="page-title">调班中心</div>
        <div class="page-sub">双方确认 + 组长审批，三步走完自动改排班</div>
      </div>
    </div>
    ${state.myRole === 'owner' ? `<div class="section-title">待我审批（${approving.length}）</div>${approvingHtml}` : ''}
    <div class="section-title">待我确认（${incoming.length}）</div>
    ${incomingHtml}
    <div class="section-title">我发起的（${mine.length}）</div>
    ${mineHtml}
    <div class="section-title">组内其他申请</div>
    ${othersHtml}
    <button class="btn-primary" id="new-swap">发起换班申请</button>
  `
  $('#new-swap').onclick = () => go('swapnew')

  async function handle(fn, id, okText) {
    const res = await fn(Number(id))
    if (res.error) { showToast(res.error.message || '操作失败'); return }
    showToast(okText)
    setTimeout(() => route(), 600)
  }
  $$('[data-accept]', main).forEach((b) => b.onclick = () => handle((id) => rpc('respond_swap_request', { p_id: id, p_accept: true, p_target_shift_id: b.dataset.tsid ? Number(b.dataset.tsid) : null }), b.dataset.accept, '已同意'))
  $$('[data-reject]', main).forEach((b) => b.onclick = () => handle((id) => rpc('respond_swap_request', { p_id: id, p_accept: false, p_target_shift_id: null }), b.dataset.reject, '已拒绝'))
  $$('[data-approve]', main).forEach((b) => b.onclick = () => handle((id) => rpc('decide_swap_request', { p_id: id, p_approve: true }), b.dataset.approve, '已通过'))
  $$('[data-deny]', main).forEach((b) => b.onclick = () => handle((id) => rpc('decide_swap_request', { p_id: id, p_approve: false }), b.dataset.deny, '已驳回'))
}

async function renderSwapNew(main, query) {
  const me = userName().trim()
  const [myShiftsRes, membersRes, allShiftsRes] = await Promise.all([
    listShiftsBetween(todayStr(), ds(addDays(new Date(), 21))),
    listTeamMembers(),
    listShiftsBetween(todayStr(), ds(addDays(new Date(), 21))),
  ])
  if (myShiftsRes.error || membersRes.error) { main.innerHTML = '<div class="error-bar">加载失败，请重试</div>'; return }
  const myShifts = myShiftsRes.data.filter((s) => (s.member_name || '').trim() === me)
  const members = membersRes.data.filter((m) => m.owner_id !== uid() && m.status !== 'inactive')
  const picked = Number(query.shift || 0)

  if (!myShifts.length) {
    main.innerHTML = `<div class="card empty-card"><img class="empty-ico" src="images/mouse-mark.svg" alt=""><div>未来 21 天没有你的班次，先去「排班」添加</div></div>`
    return
  }

  main.innerHTML = `
    <div class="page-head"><div><div class="page-title">发起换班</div><div class="page-sub">第 1 步选自己的班，第 2 步选组员，第 3 步说明原因</div></div></div>

    <div class="section-title">① 我的班次</div>
    <div class="pick-list">
      ${myShifts.map((s) => `<div class="pick-item ${Number(s.id) === picked ? 'on' : ''}" data-shift="${s.id}">
        <div class="pick-main"><div class="pick-title">${esc(normDate(s.shift_date))} · ${esc(s.period)}</div><div class="muted">${esc(s.task)}</div></div>
      </div>`).join('')}
    </div>

    <div class="section-title">② 换给谁</div>
    <div class="pick-list" id="member-list">
      ${members.length ? members.map((m) => `<div class="pick-item" data-member="${esc(m.owner_id)}" data-name="${esc(m.display_name)}">
        <div class="pick-main"><div class="pick-title">${esc(m.display_name)}</div><div class="muted">${ROLE_TEXT[m.role] || '组员'}</div></div>
      </div>`).join('') : '<div class="empty">组里还没有其他成员</div>'}
    </div>

    <div class="section-title">③ 换成对方的哪一班（可不选）</div>
    <div class="pick-list" id="their-list"><div class="empty">先选组员</div></div>

    <div class="card">
      <label class="field-label">说明（选填）</label>
      <textarea class="field-input" id="swap-reason" placeholder="如：周四有课，想换到周五"></textarea>
      <div id="swap-msg" class="form-msg"></div>
      <button class="btn-primary" id="submit-swap">提交申请</button>
    </div>
  `

  let chosenShift = picked || null
  let chosenMember = null
  let chosenMemberName = ''
  let chosenTheirShift = null

  function renderTheir() {
    const box = $('#their-list')
    if (!chosenMember) { box.innerHTML = '<div class="empty">先选组员</div>'; return }
    const theirs = allShiftsRes.data.filter((s) => (s.member_name || '').trim() === String(chosenMemberName).trim() && Number(s.id) !== Number(chosenShift))
    if (!theirs.length) { box.innerHTML = '<div class="empty">对方未来 21 天没有排班，只能请对方顶班</div>'; return }
    box.innerHTML = theirs.map((s) => `<div class="pick-item ${Number(s.id) === Number(chosenTheirShift) ? 'on' : ''}" data-their="${s.id}">
      <div class="pick-main"><div class="pick-title">${esc(normDate(s.shift_date))} · ${esc(s.period)}</div><div class="muted">${esc(s.task)}</div></div>
    </div>`).join('')
    $$('[data-their]', box).forEach((el) => el.onclick = () => {
      chosenTheirShift = Number(el.dataset.their)
      renderTheir()
    })
  }

  $$('[data-shift]', main).forEach((el) => el.onclick = () => {
    chosenShift = Number(el.dataset.shift)
    $$('[data-shift]', main).forEach((x) => x.classList.toggle('on', x === el))
  })
  $$('[data-member]', main).forEach((el) => el.onclick = () => {
    chosenMember = el.dataset.member
    chosenMemberName = el.dataset.name
    chosenTheirShift = null
    $$('[data-member]', main).forEach((x) => x.classList.toggle('on', x === el))
    renderTheir()
  })

  $('#submit-swap').onclick = async () => {
    const msg = $('#swap-msg')
    msg.textContent = ''
    if (!chosenShift) { msg.textContent = '请选择你自己的班次'; return }
    if (!chosenMember) { msg.textContent = '请选择要换给谁'; return }
    const btn = $('#submit-swap')
    btn.disabled = true
    btn.textContent = '提交中…'
    const res = await rpc('create_swap_request', {
      p_shift_id: Number(chosenShift),
      p_target_uid: chosenMember,
      p_target_shift_id: chosenTheirShift ? Number(chosenTheirShift) : null,
      p_reason: $('#swap-reason').value.trim(),
    })
    btn.disabled = false
    btn.textContent = '提交申请'
    if (res.error) {
      const m = String(res.error.message || '')
      msg.textContent = m.indexOf('已存在') >= 0 || m.indexOf('23505') >= 0 ? '这条班次已有待处理的换班申请' : (m || '提交失败')
      return
    }
    showToast('已提交，等待对方确认')
    setTimeout(() => go('swap'), 700)
  }
}

// ================= 我的 =================
async function renderMine(main) {
  const from = todayStr(), to = ds(addDays(new Date(), 14))
  const [shiftsRes, swapRes, membersRes] = await Promise.all([
    listShiftsBetween(from, to), listSwapRequests(), listTeamMembers(),
  ])
  const me = userName().trim()
  const myShifts = (shiftsRes.data || []).filter((s) => (s.member_name || '').trim() === me)
  const rows = swapRes.data || []
  const incoming = rows.filter((r) => r.target_uid === uid() && r.status === 'pending_target').length
  const approving = state.myRole === 'owner' ? rows.filter((r) => r.status === 'pending_leader').length : 0

  const shiftHtml = myShifts.length
    ? myShifts.map((s) => `
      <div class="row-item">
        <div class="row-main">
          <div class="row-title">${esc(normDate(s.shift_date))} · ${esc(s.period)}</div>
          <div class="muted">${esc(s.task)}</div>
        </div>
        <span class="tag ${s.status === 'planned' ? 'tag-warn' : ''}">${s.status === 'planned' ? '待完成' : '已完成'}</span>
      </div>`).join('')
    : '<div class="empty">未来 14 天没有你的班次</div>'

  main.innerHTML = `
    <div class="hero">
      <div class="hero-top">
        <div>
          <div class="hero-eyebrow">${esc(state.team.name)}</div>
          <div class="hero-title">${esc(userName())}</div>
          <div class="hero-date">${ROLE_TEXT[state.myRole] || '组员'} · ${membersRes.data.length} 名成员</div>
        </div>
        <div class="hero-badge"><img src="images/mouse-mark-white.svg" alt=""></div>
      </div>
    </div>

    <div class="stat-row">
      <div class="stat-mini" data-go="swap"><div class="stat-mini-num">${incoming}</div><div class="stat-mini-label">待我确认</div></div>
      <div class="stat-mini" data-go="swap"><div class="stat-mini-num">${approving}</div><div class="stat-mini-label">待我审批</div></div>
      <div class="stat-mini" data-go="fill"><div class="stat-mini-num">${myShifts.length}</div><div class="stat-mini-label">我的班次</div></div>
    </div>

    <div class="entry-grid">
      <div class="entry" data-go="fill"><span class="entry-ico">填</span><span class="entry-txt">值日填报</span></div>
      <div class="entry" data-go="swap"><span class="entry-ico">换</span><span class="entry-txt">调班中心</span></div>
      <div class="entry" data-go="team"><span class="entry-ico">组</span><span class="entry-txt">小组成员</span></div>
      <div class="entry" data-go="shift"><span class="entry-ico">班</span><span class="entry-txt">我的排班</span></div>
    </div>

    <div class="section-title">我的排班（未来 14 天）</div>
    <div class="card">${shiftHtml}</div>

    <div class="section-title">小组</div>
    <div class="card">
      <div class="row-item"><div class="row-main"><div class="row-title">${esc(state.team.name)}</div><div class="muted">${ROLE_TEXT[state.myRole] || '组员'}</div></div><span class="tag">在组</span></div>
    </div>

    <button class="logout-btn" id="logout-btn">退出登录</button>
  `
  $$('[data-go]', main).forEach((el) => el.addEventListener('click', () => go(el.dataset.go)))
  $('#logout-btn').onclick = logout
}

// ================= 小组 =================
async function renderTeam(main) {
  const membersRes = await listTeamMembers()
  const members = membersRes.data || []
  let invite = ''
  if (state.myRole === 'owner') {
    const r = await rpc('get_my_invite_code', { p_team_id: Number(tid()) })
    if (!r.error) invite = String(r.data || '')
  }
  const others = state.myTeams.filter((t) => Number(t.id) !== Number(tid()))

  main.innerHTML = `
    <div class="page-head"><div><div class="page-title">${esc(state.team.name)}</div><div class="page-sub">${members.length} 名成员 · 你是${ROLE_TEXT[state.myRole] || '组员'}</div></div></div>

    ${state.myRole === 'owner' && invite ? `
    <div class="card">
      <div class="section-title">邀请码（仅组长可见）</div>
      <div class="invite-code" id="invite-code">${esc(invite)}</div>
      <div class="hint">把邀请码发给组员，他们在登录页输入即可以加入。</div>
      <button class="btn-ghost" id="copy-code">复制邀请码</button>
    </div>` : ''}

    <div class="section-title">成员</div>
    <div class="card">
      ${members.map((m) => `
        <div class="row-item">
          <span class="avatar">${esc((m.display_name || '?').slice(0, 1))}</span>
          <div class="row-main"><div class="row-title">${esc(m.display_name || '未命名')}${m.owner_id === uid() ? '（我）' : ''}</div><div class="muted">${ROLE_TEXT[m.role] || '组员'}</div></div>
          ${m.role === 'owner' ? '<span class="tag">组长</span>' : ''}
        </div>`).join('') || '<div class="empty">暂无成员</div>'}
    </div>

    ${others.length ? `
    <div class="section-title">我加入的其他小组</div>
    <div class="card">
      ${others.map((t) => `<div class="row-item" data-switch="${t.id}"><div class="row-main"><div class="row-title">${esc(t.name)}</div><div class="muted">${ROLE_TEXT[t.myRole] || '组员'}</div></div><span class="tag tag-gray">切换</span></div>`).join('')}
    </div>` : ''}

    <div class="card">
      <button class="btn-danger" id="leave-team">退出这个小组</button>
      <div class="hint">退出后你看不到该组的排班与记录；组长退出前请先转让组长。</div>
    </div>
  `

  if ($('#copy-code')) {
    $('#copy-code').onclick = async () => {
      try { await navigator.clipboard.writeText(invite); showToast('已复制') }
      catch (e) { showToast('复制失败，请长按选择') }
    }
  }
  $$('[data-switch]', main).forEach((el) => el.onclick = async () => {
    localStorage.setItem(TEAM_KEY, String(el.dataset.switch))
    await loadContext()
    showToast('已切换小组')
    go('home')
  })
  $('#leave-team').onclick = async () => {
    if (!confirm('确定退出「' + state.team.name + '」吗？')) return
    const res = await leaveTeam()
    if (res.error) { showToast(res.error.message || '退出失败'); return }
    localStorage.removeItem(TEAM_KEY)
    await loadContext()
    showToast('已退出小组')
    go('home')
  }
}

// ================= 编辑表单 =================
const PERIODS = ['早班', '晚班', '夜班', '周末班']
const SHIFT_TASKS = ['饲喂与饮水检查', '换笼与垫料', '健康观察', '笼具消毒', '环境监测', '动物房清洁', '其他']

function inputField(label, key, value, opts) {
  const o = opts || {}
  if (o.type === 'select') {
    const options = o.options.map((v) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(v)}</option>`).join('')
    return `<div class="field"><label class="field-label ${o.required ? 'required' : ''}">${label}</label>
      <select class="field-input" data-key="${key}">${options}</select></div>`
  }
  if (o.type === 'textarea') {
    return `<div class="field"><label class="field-label ${o.required ? 'required' : ''}">${label}</label>
      <textarea class="field-input" data-key="${key}" placeholder="${esc(o.placeholder || '')}">${esc(value)}</textarea></div>`
  }
  if (o.type === 'date') {
    return `<div class="field"><label class="field-label ${o.required ? 'required' : ''}">${label}</label>
      <input class="field-input" type="date" data-key="${key}" value="${esc(value)}"></div>`
  }
  return `<div class="field"><label class="field-label ${o.required ? 'required' : ''}">${label}</label>
    <input class="field-input" type="${o.inputType || 'text'}" data-key="${key}" value="${esc(value)}" placeholder="${esc(o.placeholder || '')}"></div>`
}

const EDIT_META = {
  shift: {
    title: '排班', table: 'shifts', back: 'shift',
    fields: ['shift_date', 'period', 'task', 'member_name', 'room', 'note', 'status'],
    defaults: () => ({ shift_date: todayStr(), period: '早班', task: '饲喂与饮水检查', member_name: userName(), room: '', note: '', status: 'planned' }),
  },
  mice: {
    title: '小鼠档案', table: 'mice', back: 'mice',
    fields: ['code', 'strain', 'sex', 'birth_date', 'source', 'cage_no', 'room', 'genotype', 'status', 'note'],
    defaults: () => ({ code: '', strain: '', sex: '未知', birth_date: '', source: '', cage_no: '', room: '', genotype: '', status: '在养', note: '' }),
  },
  record: {
    title: '日常记录', table: 'records', back: 'record',
    fields: ['record_date', 'category', 'mouse_code', 'cage_no', 'room', 'title', 'detail', 'abnormal', 'action_taken', 'follow_up'],
    defaults: () => ({ record_date: todayStr(), category: '饲喂饮水', title: '', mouse_code: '', cage_no: '', room: '', detail: '', abnormal: '', action_taken: '', follow_up: '' }),
  },
}

function formFieldsFor(table, f) {
  if (table === 'shift') {
    return inputField('日期', 'shift_date', f.shift_date, { type: 'date', required: true }) +
      inputField('时段', 'period', f.period, { type: 'select', options: PERIODS }) +
      inputField('值班任务', 'task', f.task, { type: 'select', options: SHIFT_TASKS }) +
      inputField('值班人', 'member_name', f.member_name, { required: true, placeholder: '姓名' }) +
      inputField('屏障房间', 'room', f.room, { placeholder: '如：SPF鼠房 A 区' }) +
      inputField('状态', 'status', f.status, { type: 'select', options: ['planned', 'done'] }) +
      inputField('备注', 'note', f.note, { type: 'textarea', placeholder: '交接事项、注意事项等' })
  }
  if (table === 'mice') {
    return inputField('小鼠编号 / 耳标', 'code', f.code, { required: true, placeholder: '如：A-0231' }) +
      inputField('品系', 'strain', f.strain, { placeholder: '如：C57BL/6J' }) +
      inputField('性别', 'sex', f.sex, { type: 'select', options: ['未知', '雄', '雌'] }) +
      inputField('出生日期', 'birth_date', f.birth_date, { type: 'date' }) +
      inputField('来源', 'source', f.source, { placeholder: '供应商 / 繁殖批次' }) +
      inputField('笼位编号', 'cage_no', f.cage_no, { placeholder: '如：A3-12' }) +
      inputField('屏障房间', 'room', f.room, { placeholder: '如：SPF鼠房 A 区' }) +
      inputField('基因型', 'genotype', f.genotype, { placeholder: '如：WT / KO / 转基因' }) +
      inputField('状态', 'status', f.status, { type: 'select', options: ['在养', '已处置', '死亡', '转出', '其他'] }) +
      inputField('备注', 'note', f.note, { type: 'textarea', placeholder: '毛色、特殊标记、健康状况等' })
  }
  return inputField('日期', 'record_date', f.record_date, { type: 'date', required: true }) +
    inputField('记录类别', 'category', f.category, { type: 'select', options: RECORD_CATEGORIES.slice(1) }) +
    inputField('标题', 'title', f.title, { required: true, placeholder: '一句话概括本次操作' }) +
    inputField('关联小鼠编号', 'mouse_code', f.mouse_code, { placeholder: '如：A-0231，可留空' }) +
    '<div class="form-row">' +
      inputField('笼位', 'cage_no', f.cage_no, { placeholder: '如：A3-12' }) +
      inputField('屏障房间', 'room', f.room, { placeholder: '如：A 区' }) +
    '</div>' +
    inputField('详细说明', 'detail', f.detail, { type: 'textarea', placeholder: '操作过程、数量、状态等' }) +
    '<div class="section-title">异常与处置（SPF 重点）</div>' +
    inputField('异常情况', 'abnormal', f.abnormal, { type: 'textarea', placeholder: '无异常可留空；如有，描述症状、数量、时间' }) +
    inputField('处置措施', 'action_taken', f.action_taken, { type: 'textarea', placeholder: '隔离、给药、上报等' }) +
    inputField('随访结果', 'follow_up', f.follow_up, { type: 'textarea', placeholder: '后续观察结果' })
}

async function renderEdit(table, id, main) {
  const meta = EDIT_META[table]
  if (!meta) { main.innerHTML = '<div class="empty">页面不存在</div>'; return }
  const isEdit = !!id
  let form = meta.defaults()

  if (isEdit) {
    const { data, error } = await cloud.database.from(meta.table).select('*').eq('id', id).maybeSingle()
    if (error || !data) { main.innerHTML = '<div class="error-bar">记录不存在或已被删除</div>'; return }
    form = Object.assign({}, form, data)
  }

  main.innerHTML = `
    <div class="page-head">
      <div><div class="page-title">${isEdit ? '编辑' : '新增'}${meta.title}</div><div class="page-sub">${esc(state.team.name)}</div></div>
    </div>
    <div id="edit-msg" class="form-msg"></div>
    <div class="card">${formFieldsFor(table, form)}</div>
    <button class="btn-primary" id="save-btn">${isEdit ? '保存修改' : '保存'}</button>
    ${isEdit ? '<button class="btn-danger" id="delete-btn">删除这条记录</button>' : ''}
    <button class="logout-btn" id="cancel-btn">返回</button>
  `

  $('#cancel-btn').onclick = () => go(meta.back)
  $('#save-btn').onclick = async () => {
    const msg = $('#edit-msg')
    msg.textContent = ''
    const payload = {}
    $$('[data-key]', main).forEach((el) => { payload[el.dataset.key] = el.value })
    const required = { shift: ['shift_date', 'member_name', 'task'], mice: ['code'], record: ['record_date', 'title'] }[table]
    const labels = { shift_date: '日期', member_name: '值班人', task: '值班任务', code: '小鼠编号', title: '标题' }
    for (const key of required) {
      if (!String(payload[key] || '').trim()) { msg.textContent = '请填写：' + (labels[key] || key); return }
    }
    const row = {}
    meta.fields.forEach((k) => {
      if (payload[k] !== undefined && payload[k] !== '') row[k] = payload[k]
    })
    row.owner_name = userName()
    if (!isEdit) row.team_id = tid()

    const btn = $('#save-btn')
    btn.disabled = true
    const res = isEdit
      ? await cloud.database.from(meta.table).update(row).eq('id', id)
      : await cloud.database.from(meta.table).insert(row)
    btn.disabled = false
    if (res.error) { msg.textContent = res.error.message || '保存失败，请重试'; return }
    showToast('已保存')
    setTimeout(() => go(meta.back), 400)
  }

  if (isEdit) {
    $('#delete-btn').onclick = async () => {
      if (!confirm('删除后无法恢复，确定删除吗？')) return
      const { error } = await cloud.database.from(meta.table).delete().eq('id', id)
      if (error) { showToast(error.message || '删除失败'); return }
      showToast('已删除')
      setTimeout(() => go(meta.back), 400)
    }
  }
}

// ================= 启动 =================
async function boot() {
  setLoading(true)
  try {
    const session = await restoreAuth()
    if (session) {
      state.session = session
      await enterApp()
    } else {
      enterLogin()
    }
  } catch (e) {
    console.error('[SPF] boot failed', e)
    enterLogin()
  } finally {
    setLoading(false)
  }
}

$('#send-code-btn').addEventListener('click', sendEmailCode)
$('#login-form').addEventListener('submit', submitEmailOtp)
$$('.tab').forEach((btn) => btn.addEventListener('click', () => go(btn.dataset.tab)))
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.session) return
  if ($('#app-view').classList.contains('hidden')) return
  // 正在填写的页面不要自动重渲染，否则切出去再回来输入内容会被清空
  const h = String(location.hash || '')
  if (h.indexOf('#fill') === 0 || h.indexOf('#swapnew') === 0 || h.indexOf('#edit') === 0) return
  route()
})

boot()
