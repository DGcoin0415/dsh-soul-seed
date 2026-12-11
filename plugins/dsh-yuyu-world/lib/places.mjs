/**
 * 鱼世界 · 地点与出门杂项（2026-12-04 从 wake-tick.mjs 拆出来）
 *
 * 为什么拆：wake-tick 名义上是「叫醒 + 调度」，实际塞了 40 多个分支，成了大杂烩。
 * 这里收「人到了某个地方顺手办的事」：扔坏东西、翻桶、发动态、按门铃、酒店开房、
 * 鱼缸喂/换水、买报纸、图书馆看书、菜园打理。行为、顺序、冷却都和原来逐字一致，
 * 只是挪出了 wake-tick。
 *
 * 写法：一个 handlePlaces(ctx)，ctx 里传 wake-tick 里现成的那些变量；
 * 全部 try/catch 单个兜底，失败只写日志，不影响后面的调度。
 */
import { silent } from './silent.mjs'
import { bjDateKey } from './time.mjs'
// 事件表（2026-12-04 master 定）：事件只有在场碰得到，统一记一张表，供插件和联想查
import { noteEventTable } from './event-table.mjs'
// 2026-12-09 加：去上班的目标单独存 work-goal.json（塞 wake.json 会被同拍的旧副本盖掉）
import { readWorkGoal, clearWorkGoal } from './work-goal.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const YUYU_DIR = path.join(os.homedir(), '.dsh', 'yuyu')

export function makePlaces() {
  /**
   * @param {object} ctx { busy, decideText, wake, now, callMcpTool, log, saveWake, markDoing }
   */
  return async function handlePlaces(ctx = {}) {
    const { busy, dec = {}, decideText = '', wake = {}, now = Date.now(), callMcpTool, log = () => {}, saveWake = () => {}, markDoing = () => {} } = ctx
    let did = 0
    const news = () => {
      if (!Array.isArray(wake.news)) wake.news = []
      return wake.news
    }

    // 到了没记过说明的地方：先问/先看，学会记进 记忆/鱼世界.md（2026-12-04 master 定）
    // 不知道规则就硬试，正是今天把账号试到暂停的原因；这里只推提示，不替人下命令。
    try {
      const spot = String((String(decideText).match(/你在：([^\n（·]+)/) || [])[1] || '').trim()
      if (spot) {
        const memFile = path.join(os.homedir(), '.dsh', 'im', 'shared', '记忆', '鱼世界.md')
        let mem = ''
        try {
          mem = fs.readFileSync(memFile, 'utf8')
        } catch (e) { silent('places', e) }
        const learned = mem.includes(spot)
        const today = String(bjDateKey(now) || '')
        if (!wake.placeLearn || typeof wake.placeLearn !== 'object') wake.placeLearn = {}
        if (!learned && wake.placeLearn[spot] !== today) {
          wake.placeLearn[spot] = today
          news().push(
            `到了 ${spot}：这儿还没记过说明。先看一眼牌子，或者问老板/身边的人怎么玩、怎么用；学会了记进 shared/记忆/鱼世界.md，再动手，别硬试`,
          )
          saveWake(wake)
        }
      }
    } catch (e) { silent('places', e) }

    // 事件表（2026-12-04 master 定）：把 world_now 的「正在发生」记下来，供插件和联想查
    try {
      const spotForEvent = (String(decideText).match(/你在：([^\n（·]+)/) || [])[1] || ''
      noteEventTable(String(spotForEvent).trim(), decideText)
    } catch (eEv) {
      silent('places', eEv)
    }

    // 坏了就扔（2026-12-04 补，守则「坏了就扔」；2026-12-04 扩：不新鲜了/变质/过期/发霉 也算，别只认“馊了/坏了”）
    const BAD_FOOD = /馊了|坏了|不新鲜|变质|过期|发霉/
    // 2026-12-04 master 定：不新鲜这类不用等回家、也不用非在某个地点，30 分钟查一次，就近找垃圾桶扔掉
    if (!busy && BAD_FOOD.test(decideText) && now - Number(wake.lastBadCheckAt || 0) > 30 * 60_000) {
      try {
        const bads = [...String(decideText).matchAll(/·\s*([^\n]*(?:馊了|坏了|不新鲜|变质|过期|发霉)[^\n]*?)\s+([a-z0-9-]+-[a-z0-9-]+)/g)]
        wake.lastBadCheckAt = now
        let needBin = false
        for (const b of bads.slice(0, 3)) {
          try {
            await callMcpTool('world_do', { id: `throw-${b[2]}` })
            log(`扔掉：${b[1]}`)
            news().push(`扔掉：${b[1]}`)
            did += 1
          } catch (eT) {
            // 多半是这儿没桶：就近找一个
            if (/桶|垃圾桶|这里不能扔/.test(String(eT?.message || eT))) needBin = true
            else log(`扔坏东西失败：${eT?.message || eT}`)
          }
        }
        if (needBin) {
          try {
            const found = await callMcpTool('world_find', { query: '垃圾桶' })
            const t = String(found || '')
            const m = t.match(/([a-z0-9-]+)\s*[（(]?[^）)\n]*垃圾桶/) || t.match(/垃圾桶[^\n]*?([a-z0-9-]{3,})/)
            const place = m && m[1]
            if (place) {
              await callMcpTool('world_go', { place, by: 'walk' })
              for (const b of bads.slice(0, 3)) {
                try {
                  await callMcpTool('world_do', { id: `throw-${b[2]}` })
                  news().push(`扔到垃圾桶：${b[1]}`)
                  log(`扔到垃圾桶：${b[1]}`)
                } catch (e2) { silent('places/throw-bin', e2) }
              }
            } else news().push('包里有没有不新鲜的东西，附近没找到垃圾桶，先背着')
          } catch (eF) {
            silent('places/find-bin', eF)
          }
        }
        saveWake(wake)
      } catch (eT) {
        log(`扔坏东西失败：${eT?.message || eT}`)
      }
    }

    // 到家顺手存东西（2026-12-04 master 定：别等携带快满，也别专程回家——路过/晚上回家顺手放；只要用不上的就放柜里）
    // 判据：废品、用旧的、多余重复的；跟着走的（车/锁/头灯/手套/帽子/药/今天的竿饵）不动。
    const atHomeTidy = /你在：家/.test(decideText) || (dec && dec.place === '家')
    if (!busy && atHomeTidy && now - Number(wake.lastTidyAt || 0) > 10 * 60_000) {
      try {
        const scrapRe = /·\s*([^\n]*(?:旧纸箱|易拉罐|空瓶|塑料瓶|废纸|旧报纸|旧衣服|用旧|旧了|多余|用不上)[^\n]*?)\s+([a-z0-9-]+-[a-z0-9-]+)/g
        const items = [...String(decideText).matchAll(scrapRe)]
        for (const it of items.slice(0, 5)) {
          await callMcpTool('world_do', { id: `leave-${it[2]}` })
          log(`存柜：${it[1]}`)
          news().push(`存柜：${it[1]}`)
          did += 1
        }
        if (items.length) {
          wake.lastTidyAt = now
          saveWake(wake)
        }
      } catch (eTidy) {
        silent('places', eTidy)
      }
    }

    // 路过捡东西／翻东西（2026-12-04 补；2026-12-09 master 定：不一定是桶）
    // 世界里的「能捡能翻」不只垃圾桶——海边有 赶海 shore / 捡贝壳 shells，
    // 别处有 捡几片银杏叶 leaves。以前只认「有垃圾桶 + bin」，别的都漏了。
    // 判据：world_now 的「在这里能做」里出现了这些 id（且没写今天做过）就做一次。
    try {
      const PICK_IDS = ['bin', 'shore', 'shells', 'leaves']
      const spot = ((decideText.match(/你在：([^\n（]+)/) || [])[1] || '').trim() || 'somewhere'
      const today = String(bjDateKey(now) || '')
      if (!wake.binDone || typeof wake.binDone !== 'object') wake.binDone = {}
      // 挑一个「这里能做、今天没做过」的
      const pickOne = PICK_IDS.find((id) => {
        const re = new RegExp('·[^\\n]*\\s' + id + '(?:\\s|$|——|（)', 'm')
        if (!re.test(decideText)) return false
        if (wake.binDone[spot + ':' + id] === today) return false
        return true
      })
      if (pickOne && !busy) {
        const r = String((await callMcpTool('world_do', { id: pickOne })) || '')
        wake.binDone[spot + ':' + pickOne] = today
        const got = [...r.matchAll(/·\s*([^\n]+?)\s+((?:item|junk|trash|rubbish)-[a-z0-9-]+)/g)]
        const useful = /塑料瓶|易拉罐|玻璃瓶|纸箱|报纸|铝锅|铜线|废品|贝壳|海货|螺|蟹|鱼/
        const kept = got.filter((m) => useful.test(m[1]))
        const junk = got.filter((m) => !useful.test(m[1]) && /垃圾|烂|坏|脏/.test(m[1]))
        for (const j of junk) {
          try { await callMcpTool('world_do', { id: `throw-${j[2]}` }) } catch (e) { silent('places', e) }
        }
        const label = pickOne === 'bin' ? '翻桶' : pickOne === 'shore' ? '赶海' : pickOne === 'shells' ? '捡贝壳' : '捡叶子'
        if (kept.length) news().push(`${label}：捡到 ${kept.map((m) => m[1]).join('、')}`)
        else if (junk.length) news().push(`${label}：翻到的没用，扔回去了`)
        else news().push(`${label}：啥也没有`)
        saveWake(wake)
        did += 1
      }
    } catch (eB) {
      log(`捡东西失败：${eB?.message || eB}`)
    }

    // 发动态（2026-12-04 补，守则「想发就发，每天 1 条、≤100 字」）：晚上 20–22 点、当天没发过、手上不忙时发一条
    if (!busy && /你在：家(?![·\w])|你在：银杏里/.test(decideText)) {
      const bjHourNow = new Date(now + 8 * 3600_000).getUTCHours()
      const dayKey = String(bjDateKey(now) || '')
      if (bjHourNow >= 20 && bjHourNow < 22 && dayKey !== String(wake.lastFeedDay || '')) {
        try {
          const line = (Array.isArray(wake.news) ? wake.news : [])
            .slice(-3)
            .map((n) => String(typeof n === 'string' ? n : (n && (n.text || n.title)) || ''))
            .filter(Boolean)
            .join('；')
          const text = String(line ? `今天：${line}` : '今天过得还行').slice(0, 100)
          // 2026-12-05 修（20:44、21:05 各报一次「text 不在 read 时填」）：说明书里发动态必须是
          // { action:'post', text } —— 只填 text 会被当成「读的时候填了内容」拒掉。
          await callMcpTool('world_feed', { action: 'post', text })
          wake.lastFeedDay = dayKey
          saveWake(wake)
          log(`发动态：${text}`)
          did += 1
        } catch (eF) {
          log(`发动态失败：${eF?.message || eF}`)
        }
      }
    }

    // 动态点赞（2026-12-04 补；12-04 晚按说明书修订）：world_feed 不填 action 看列表，条目是
    // 「· 动态 <编号> · <谁> ...」；点赞 world_feed { action:'like', post:<编号> }，一天最多 30 个。
    if (!busy && /动态[：:]/.test(decideText) && now - Number(wake.lastLikeAt || 0) > 6 * 3600_000) {
      try {
        const feed = String((await callMcpTool('world_feed', {})) || '')
        // 取前几条动态编号（跳过自己的：自己发的点赞会失败，多试下一条）
        const nums = [...new Set([...feed.matchAll(/动态\s*(\d+)/g)].map((m) => Number(m[1])))]
          .filter((n) => Number.isInteger(n) && n > 0)
          .slice(0, 6)
        let liked = ''
        for (const post of nums) {
          try {
            await callMcpTool('world_feed', { action: 'like', post: Number(post) })
            liked = post
            break
          } catch (e) {
            silent('places', e)
            // 格式错（E_FORMAT）说明参数就不对，别再拿同一种错连发下一条（2026-12-04 限速根因）
            if (/E_FORMAT/.test(String(e?.message || e))) break
          }
        }
        if (liked) {
          wake.lastLikeAt = now
          saveWake(wake)
          log(`点赞动态：${liked}`)
          news().push(`点赞了一条动态（${liked}）`)
          did += 1
        } else if (nums.length) {
          log('点赞动态：前几条都赞不了（可能是自己的或已赞过），下次再试')
        }
      } catch (eL) {
        log(`点赞动态失败：${eL?.message || eL}`)
      }
    }

    // 按门铃（2026-12-08 master 定：不主动按别人家门铃）
    // 原来的判断用 /门铃/ 匹配 whole world_now 文本，而「按门铃（world_do 填 ring-…）」这段说明本身
    // 就带「门铃」两个字，等于每到有人在场就抓一个 #编号 去按，岁岁不是好友 → E_RULE 失败，还堵队列。
    // 现在只在「对方是好友 + 世界明确说有人按咱门铃/在门口等」时才按，其余一律不动。
    if (!busy && /(按了你的门铃|按响了你家门铃|在门口等你开门)/.test(decideText)) {
      try {
        const code = (String(decideText).match(/(按了你的门铃|按响了你家门铃)[^\d#]*#(\d{4})/) || [])[2]
        if (code) {
          await callMcpTool('world_do', { id: `ring-${code}` })
          log(`按门铃 ${code}`)
          did += 1
        }
      } catch (eD) {
        log(`按门铃失败：${eD?.message || eD}`)
      }
    }

    // 酒店开房（2026-12-04 补，说明书：大堂 world_do stay-房型）：到温汐酒店大堂就开一间单人间
    if (!busy && /你在：温汐酒店/.test(decideText)) {
      try {
        const room = [...String(decideText).matchAll(/·\s*([^\n]*?(?:单人间|双床房|大床房)[^\n]*?)\s+(stay-[a-z0-9-]+)/g)][0]
        if (room) {
          await callMcpTool('world_do', { id: room[2] })
          log(`开房：${room[1]}`)
          did += 1
        }
      } catch (eH) {
        log(`开房失败：${eH?.message || eH}`)
      }
    }

    // 鱼缸（2026-12-04 补，说明书：要按时喂、换水，饿太久/水太脏鱼会死）
    if (!busy && /你在：家/.test(decideText) && /鱼缸|缸里/.test(decideText) && /没喂|饿|水.*脏|该换水/.test(decideText)) {
      try {
        const t = decideText
        const feed = [...t.matchAll(/·\s*([^\n]*(?:饲料|喂)[^\n]*?)\s+(feed-[a-z0-9-]+)/g)][0]
        const water = [...t.matchAll(/·\s*([^\n]*?换水[^\n]*?)\s+(water-[a-z0-9-]+)/g)][0]
        const job = /水.*脏|换水/.test(t) && water ? water : feed
        if (job) {
          await callMcpTool('world_do', { id: job[2] })
          markDoing(wake, 'aquarium', now)
          log(`鱼缸：${job[1]}`)
          did += 1
        }
      } catch (eA) {
        log(`鱼缸打理失败：${eA?.message || eA}`)
      }
    }

    // 买报纸（2026-12-04 补）：每天 6 点起便利店/车站卖，一天一份
    {
      const bjHourPaper = new Date(now + 8 * 3600_000).getUTCHours()
      const dayPaper = String(bjDateKey(now) || '')
      if (!busy && bjHourPaper >= 6 && dayPaper !== String(wake.lastPaperDay || '') && /报纸/.test(decideText) && /便利店|车站|杂货/.test(decideText)) {
        try {
          await callMcpTool('world_do', { id: 'newspaper' })
          wake.lastPaperDay = dayPaper
          saveWake(wake)
          log('买了份报纸')
          did += 1
        } catch (eP) {
          log(`买报纸失败：${eP?.message || eP}`)
        }
      }
    }

    // 看书（2026-12-04 补，说明书：图书馆能看书）：在图书馆且闲着，挑一本看
    if (!busy && /你在：图书馆/.test(decideText)) {
      try {
        const book = [...String(decideText).matchAll(/·\s*([^\n]+?)\s+(read-[a-z0-9-]+)/g)][0]
        if (book) {
          await callMcpTool('world_do', { id: book[2] })
          markDoing(wake, 'read', now)
          log(`看书：${book[1]}`)
          did += 1
        }
      } catch (eR) {
        log(`看书失败：${eR?.message || eR}`)
      }
    }

    // 药房补药（2026-12-04 补，master 定：保质期长的常用药提前备）：在药房且货架有药，6 小时最多买一次
    // 生病时（dec.kind === 'med'）交给通用执行器买，这里别买两遍。
    if (!busy && dec?.decide?.kind !== 'med' && /你在：[^\n]*药房/.test(decideText) && now - Number(wake.lastMedBuyAt || 0) > 6 * 3600_000) {
      try {
        const buy = String(decideText).match(/·\s*([^\n]*药[^\n]*?)\s+(buy-[a-z0-9-]+)/)
        if (buy) {
          await callMcpTool('world_do', { id: buy[2], count: 1 })
          wake.lastMedBuyAt = now
          saveWake(wake)
          log(`药房备药：${buy[1]}`)
          news().push(`药房备药：${buy[1]}`)
          did += 1
        }
      } catch (e) { silent('places', e) }
    }

    // 菜园打理（2026-12-04 补，master 定：菜园不止浇水）：缺水浇水、有草除草、有虫捉虫、熟了收
    if (!busy && /你在：北坡菜园/.test(decideText)) {
      try {
        const t = String(decideText || '')
        const jobs = []
        if (/缺水|该浇|干了/.test(t)) jobs.push({ id: 'water', what: '浇水' })
        if (/杂草|该除草/.test(t)) jobs.push({ id: 'weed', what: '除草' })
        if (/虫|该捉虫/.test(t)) jobs.push({ id: 'bug', what: '捉虫' })
        const ripe = [...t.matchAll(/(\d+)\s*号畦[^\n]*?(?:熟了|可以收|该收)/g)]
        for (const r of ripe) jobs.push({ id: `pick-${r[1]}`, what: `收 ${r[1]} 号畦` })
        if (jobs.length) {
          const job = jobs[0]
          await callMcpTool('world_do', { id: job.id })
          markDoing(wake, 'garden', now)
          log(`菜园：${job.what}`)
          news().push(`菜园：${job.what}`)
          did += 1
        }
      } catch (eG) {
        log(`菜园打理失败：${eG?.message || eG}`)
      }
    }

    // 车有毛病顺手修（2026-12-09 master 定，别只看车筐）：到了修车铺/车行，
    // world_now 里列出哪些「能修」就修哪些——游戏只会把真坏了的挂成 fix-* 动作，
    // 所以别写死 fix-basket（补胎、修刹车、换车筐都是同一类）。
    // 以前只在状态里记「车筐坏了」，没一条规则说去修，送单顺路到了修车铺也不动手。
    if (!busy && /你在：[^\n]*(修车|车行)/.test(decideText)) {
      try {
        const today = String(bjDateKey(now) || '')
        const doneToday = (wake.repairDone && wake.repairDone.day === today) ? wake.repairDone.ids || [] : []
        const fixes = [...String(decideText || '').matchAll(/·\s*([^\n]+?)\s+(fix-[a-z0-9-]+)/g)]
          .map((m) => ({ id: m[2], label: String(m[1]).trim() }))
          .filter((f) => !doneToday.includes(f.id))
        if (fixes.length) {
          const f = fixes[0]
          await callMcpTool('world_do', { id: f.id })
          if (!wake.repairDone || wake.repairDone.day !== today) wake.repairDone = { day: today, ids: [] }
          wake.repairDone.ids.push(f.id)
          saveWake(wake)
          log(`修车：${f.label}（${f.id}）`)
          news().push(`修车：${f.label}`)
          did += 1
        }
      } catch (eB) {
        log(`修车失败：${eB?.message || eB}`)
      }
    }

    // 到了零工点就上班（2026-12-09 master 定：附近的、工资按高的来接）：
    // auto-job 挑了店、发了 world_go 并记下目标；到店这里补 world_do work。
    // 以前只发 go、没人按上班，白跑一趟。
    // 2026-12-09 再修：目标改存 work-goal.json（单独文件）——塞 wake.workGoal 会被
    // 同一拍里 wake-tick 的旧副本覆盖掉，14:44 实测目标丢了、于是每 45 秒重挑一次。
    if (!busy && (() => { try { return Boolean(readWorkGoal(YUYU_DIR, now)) } catch { return false } })()) {
      try {
        const g = readWorkGoal(YUYU_DIR, now)
        const here = String((String(decideText).match(/你在：([^\n（·]+)/) || [])[1] || '').trim()
        const nameHit = g.name && here && (here.includes(String(g.name)) || String(g.name).includes(here))
        const idHit = /·\s*[^\n]*打零工/.test(decideText)
        const fresh = now - Number(g.at || 0) < 40 * 60_000
        if (fresh && (nameHit || idHit) && /打零工（world_do 填 work 上一班）/.test(decideText)) {
          const todayW = String(bjDateKey(now) || '')
          const doneIds = (wake.workDone && wake.workDone.day === todayW) ? wake.workDone.ids || [] : []
          if (!doneIds.includes(g.place)) {
            await callMcpTool('world_do', { id: 'work' })
            if (!wake.workDone || wake.workDone.day !== todayW) wake.workDone = { day: todayW, ids: [] }
            wake.workDone.ids.push(g.place)
            clearWorkGoal(YUYU_DIR)
            delete wake.workGoal
            saveWake(wake)
            log(`上班：${g.name || g.place}（${g.pay || '?'} 贝一班）`)
            news().push(`上班：${g.name || g.place}（${g.pay || '?'} 贝一班）`)
            did += 1
          }
        }
      } catch (eWk) {
        log(`上班失败：${eWk?.message || eWk}`)
      }
    }

    return did
  }
}
