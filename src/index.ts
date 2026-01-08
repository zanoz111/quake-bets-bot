import 'dotenv/config'
import { Telegraf, Markup, session, Context } from 'telegraf'

const token = process.env.BOT_TOKEN
if (!token) throw new Error('BOT_TOKEN is missing in .env')

// ===== Типы (чтобы TS не ругался) =====
type Step =
  | 'WAIT_MATCH'
  | 'WAIT_ODDS'
  | 'WAIT_SCOPE'
  | 'WAIT_SIDE'
  | 'WAIT_RESULT'
  | undefined

type BetScope = 'MAPS_ONLY' | 'MAPS_PLUS_BO'
type Side = 'A' | 'B'
type BestOf = 'BO3' | 'BO5'

interface BalanceEntry {
  name: string
  balance: number
}

interface SessionData {
  step?: Step

  // матч
  playerA?: string
  playerB?: string

  // коэффициенты
  oddsA?: number
  oddsB?: number
  underdog?: string

  // кто задал кэф / кто принимает
  makerId?: number // кто ввёл кэф
  takerId?: number // кто выбирает тип и сторону

  // тип пари
  scope?: BetScope

  // выбор стороны (выбор taker)
  chosenSide?: Side

  // активность пари
  betActive?: boolean

  // баланс (на чат)
  balances?: Record<string, BalanceEntry>
}

interface MyContext extends Context {
  session: SessionData
}

const bot = new Telegraf<MyContext>(token)

// ВАЖНО: общая session на чат (группу), а не на каждого пользователя
bot.use(
  session({
    getSessionKey: (ctx) => String(ctx.chat?.id ?? ctx.from?.id ?? 'unknown'),
    defaultSession: () => ({ balances: {} }),
  })
)

// дополнительная страховка (чтобы balances всегда были)
bot.use(async (ctx, next) => {
  ctx.session ??= { balances: {} }
  ctx.session.balances ??= {}
  return next()
})

// ===== UI =====
function mainMenu() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('➕ Создать пари', 'BET_CREATE')],
    [Markup.button.callback('📊 Баланс', 'BALANCE')],
    [Markup.button.callback('ℹ️ Help', 'HELP')],
  ])
}

function betMenu() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('✅ Ввести результат', 'BET_ENTER_RESULT')],
    [Markup.button.callback('📊 Баланс', 'BALANCE')],
    [Markup.button.callback('➕ Создать новое пари', 'BET_CREATE')],
  ])
}

// ===== Helpers =====
function getUserLabel(ctx: MyContext) {
  const u = ctx.from
  const uname = u?.username ? `@${u.username}` : ''
  const fn = u?.first_name ?? ''
  return (uname || fn || String(u?.id ?? 'user')).trim()
}

function ensureBalances(ctx: MyContext) {
  if (!ctx.session.balances) ctx.session.balances = {}
  return ctx.session.balances
}

function addToBalance(ctx: MyContext, userId: number, delta: number, name: string) {
  const store = ensureBalances(ctx)
  const key = String(userId)
  if (!store[key]) store[key] = { name, balance: 0 }
  // обновляем имя, если вдруг поменялось/появился username
  store[key].name = name
  store[key].balance = Number((store[key].balance + delta).toFixed(4))
  return store[key].balance
}

function formatNumber(n: number) {
  // красиво: +1, -2, 0
  const fixed = Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
  return n > 0 ? `+${fixed}` : fixed
}

// ===== Парсеры =====
function parseMatch(text: string): { a: string; b: string } | null {
  const parts = text.split(/\s+(vs|v|–|-)\s+/i).filter(Boolean)
  if (parts.length < 2) return null
  const a = parts[0]?.trim()
  const b = parts[parts.length - 1]?.trim()
  if (!a || !b) return null
  return { a, b }
}

function parseOdds(text: string): { name: string; odds: number } | null {
  // "Spartie 2" или "Spartie 2.0"
  const m = text.trim().match(/^(.+?)\s+(\d+(?:[.,]\d+)?)$/)
  if (!m) return null
  const name = m[1].trim()
  const odds = Number(m[2].replace(',', '.'))
  if (!name || !Number.isFinite(odds) || odds <= 1) return null
  return { name, odds }
}

function parseResult(text: string): { winner: string; a: number; b: number } | null {
  // "Победил Agent 2-1" или "Agent 2-1"
  const t = text.trim()
  const m1 = t.match(/победил\s+(.+?)\s+(\d+)\s*-\s*(\d+)/i)
  if (m1) return { winner: m1[1].trim(), a: Number(m1[2]), b: Number(m1[3]) }

  const m2 = t.match(/^(.+?)\s+(\d+)\s*-\s*(\d+)$/i)
  if (m2) return { winner: m2[1].trim(), a: Number(m2[2]), b: Number(m2[3]) }

  return null
}

function normalizeName(s: string) {
  const map: Record<string, string> = {
    'А': 'A',
    'В': 'B',
    'Е': 'E',
    'К': 'K',
    'М': 'M',
    'Н': 'H',
    'О': 'O',
    'Р': 'P',
    'С': 'C',
    'Т': 'T',
    'Х': 'X',
    'У': 'Y',
    'а': 'a',
    'в': 'b',
    'е': 'e',
    'к': 'k',
    'м': 'm',
    'н': 'h',
    'о': 'o',
    'р': 'p',
    'с': 'c',
    'т': 't',
    'х': 'x',
    'у': 'y',
  }

  return s
    .trim()
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
}

function scopeText(scope?: BetScope) {
  if (scope === 'MAPS_ONLY') return 'Только на все карты'
  if (scope === 'MAPS_PLUS_BO') return 'На все карты + BO3(5)'
  return '—'
}

function detectBo(a: number, b: number): BestOf | null {
  const mx = Math.max(a, b)
  if (mx === 2) return 'BO3'
  if (mx === 3) return 'BO5'
  return null
}

function otherSide(side: Side): Side {
  return side === 'A' ? 'B' : 'A'
}

function sideToPlayerName(side: Side, playerA: string, playerB: string) {
  return side === 'A' ? playerA : playerB
}

function sideToOdds(side: Side, oddsA: number, oddsB: number) {
  return side === 'A' ? oddsA : oddsB
}

/**
 * Расчет по твоей логике:
 * - profitMaps = mapWins*myOdds - mapLosses*oppOdds
 * - profitSeries (добавляем один исход серии) = winnerPick ? +myOdds : -oppOdds
 * - total = profitMaps + profitSeries
 */
function calcProfit(params: {
  pickSide: Side
  winnerSide: Side
  scoreWinner: number
  scoreLoser: number
  oddsA: number
  oddsB: number
  scope: BetScope
}) {
  const { pickSide, winnerSide, scoreWinner, scoreLoser, oddsA, oddsB, scope } = params

  const myOdds = sideToOdds(pickSide, oddsA, oddsB)
  const oppOdds = sideToOdds(otherSide(pickSide), oddsA, oddsB)

  const pickedWonMatch = pickSide === winnerSide

  const mapWins = pickedWonMatch ? scoreWinner : scoreLoser
  const mapLosses = pickedWonMatch ? scoreLoser : scoreWinner

  const profitMaps = mapWins * myOdds - mapLosses * oppOdds
  const profitSeries = scope === 'MAPS_PLUS_BO' ? (pickedWonMatch ? myOdds : -oppOdds) : 0

  return {
    mapWins,
    mapLosses,
    profitMaps,
    profitSeries,
    profitTotal: profitMaps + profitSeries,
  }
}

// ===== Команды / кнопки =====
bot.start(async (ctx) => {
  ctx.session ??= { balances: {} }
  ctx.session.balances ??= {}

  // сбросим только текущий flow
  ctx.session.step = undefined
  ctx.session.playerA = undefined
  ctx.session.playerB = undefined
  ctx.session.oddsA = undefined
  ctx.session.oddsB = undefined
  ctx.session.underdog = undefined
  ctx.session.makerId = undefined
  ctx.session.takerId = undefined
  ctx.session.scope = undefined
  ctx.session.chosenSide = undefined
  ctx.session.betActive = false

  await ctx.reply('Мяу 😼\nЯ бот для пари по Quake Live.\nВыбирай действие:', mainMenu())
})


bot.action('HELP', async (ctx) => {
  await ctx.answerCbQuery()
  await ctx.reply(
    'Мяу 😼\nFlow:\n1) ➕ Создать пари\n2) Ввести матч: Agent vs Spartie\n3) Ввести кэф: Spartie 2\n4) Другой игрок выбирает тип пари\n5) Он же выбирает сторону\n6) ✅ Ввести результат: Победил Agent 2-1'
  )
})

bot.action('BALANCE', async (ctx) => {
  await ctx.answerCbQuery()

  const store = ensureBalances(ctx)
  const entries = Object.values(store)

  if (entries.length === 0) {
    await ctx.reply('Баланс пуст 😼\nСыграйте хотя бы одно пари.', mainMenu())
    return
  }

  // сортировка по балансу
  entries.sort((x, y) => y.balance - x.balance)

  const lines = entries.map((e, i) => `${i + 1}) ${e.name}: ${formatNumber(e.balance)}`)

  await ctx.reply(`📊 Баланс (по этому чату):\n${lines.join('\n')}`, ctx.session.betActive ? betMenu() : mainMenu())
})

bot.action('BET_CREATE', async (ctx) => {
  await ctx.answerCbQuery()

  ctx.session ??= { balances: {} }
  ctx.session.balances ??= {}

  // сбрасываем только данные пари, баланс оставляем
  const balances = ctx.session.balances ?? {}

  ctx.session.step = 'WAIT_MATCH'
  ctx.session.playerA = undefined
  ctx.session.playerB = undefined
  ctx.session.oddsA = undefined
  ctx.session.oddsB = undefined
  ctx.session.underdog = undefined
  ctx.session.makerId = undefined
  ctx.session.takerId = undefined
  ctx.session.scope = undefined
  ctx.session.chosenSide = undefined
  ctx.session.betActive = false
  ctx.session.balances = balances

  await ctx.reply('Ок! Введи матч в формате:\nAgent vs Spartie')
})

bot.action('BET_ENTER_RESULT', async (ctx) => {
  await ctx.answerCbQuery()

  if (!ctx.session.betActive || !ctx.session.playerA || !ctx.session.playerB || !ctx.session.oddsA || !ctx.session.oddsB) {
    await ctx.reply('Сейчас нет активного пари 😼\nНажми "Создать пари".', mainMenu())
    return
  }

  ctx.session.step = 'WAIT_RESULT'
  await ctx.reply(
    'Ок 😼 Введи результат в формате:\nПобедил Agent 2-1\n\n(Можно и без слова "Победил": Agent 2-1)'
  )
})

// ===== Текстовые сообщения: матч / кэф / результат =====
bot.on('text', async (ctx) => {
  const step = ctx.session.step
  const text = ctx.message.text.trim()

  // Ждём матч
  if (step === 'WAIT_MATCH') {
    const match = parseMatch(text)
    if (!match) {
      await ctx.reply('Не понял формат 😼\nНапиши так: Agent vs Spartie')
      return
    }

    ctx.session.playerA = match.a
    ctx.session.playerB = match.b
    ctx.session.step = 'WAIT_ODDS'

    await ctx.reply(`Принял матч ✅\n${match.a} vs ${match.b}\n\nТеперь введи кэф на аутсайдера в формате:\nSpartie 2`)
    return
  }

  // Ждём кэф
  if (step === 'WAIT_ODDS') {
    const { playerA, playerB } = ctx.session
    if (!playerA || !playerB) {
      ctx.session.step = undefined
      await ctx.reply('Что-то пошло не так: нет матча. Нажми "Создать пари" заново 😼')
      return
    }

    const parsed = parseOdds(text)
    if (!parsed) {
      await ctx.reply('Не понял кэф 😼\nВведи так: Spartie 2 (число должно быть > 1)')
      return
    }

    const inName = normalizeName(parsed.name)
    const isA = normalizeName(playerA) === inName
    const isB = normalizeName(playerB) === inName

    if (!isA && !isB) {
      await ctx.reply(
        `Игрок "${parsed.name}" не совпадает с матчем 😼\nДоступно: ${playerA} или ${playerB}\nНапиши, например: ${playerB} 2`
      )
      return
    }

    // Фиксируем коэффициенты: на выбранного игрока — введённый кэф, на второго — 1.0
    ctx.session.underdog = isA ? playerA : playerB
    ctx.session.oddsA = isA ? parsed.odds : 1.0
    ctx.session.oddsB = isB ? parsed.odds : 1.0

    // ВАЖНО: мяч переходит другому — фиксируем maker и ждём выбор типа пари
    ctx.session.makerId = ctx.from.id
    ctx.session.takerId = undefined
    ctx.session.scope = undefined
    ctx.session.step = 'WAIT_SCOPE'

    await ctx.reply(
      `Коэффициенты готовы 😼\n${playerA} — ${ctx.session.oddsA}\n${playerB} — ${ctx.session.oddsB}\n\nТеперь ход другого игрока.\nВыберите тип пари:`,
      Markup.inlineKeyboard([
        [Markup.button.callback('🗺️ Только на все карты', 'BET_SCOPE_MAPS')],
        [Markup.button.callback('🗺️ На все карты + BO3(5)', 'BET_SCOPE_SERIES')],
      ])
    )
    return
  }

  // Ждём результат
  if (step === 'WAIT_RESULT') {
    const { playerA, playerB, oddsA, oddsB, makerId, takerId, chosenSide, scope, betActive } = ctx.session

    if (!betActive || !playerA || !playerB || !oddsA || !oddsB || !makerId || !takerId || !chosenSide || !scope) {
      ctx.session.step = undefined
      await ctx.reply('Нет активного завершенного пари 😼\nНажми "Создать пари".', mainMenu())
      return
    }

    const parsed = parseResult(text)
    if (!parsed) {
      await ctx.reply('Не понял результат 😼\nПример: Победил Agent 2-1')
      return
    }

    const winnerNorm = normalizeName(parsed.winner)
    const aNorm = normalizeName(playerA)
    const bNorm = normalizeName(playerB)

    let winnerSide: Side | null = null
    if (winnerNorm === aNorm) winnerSide = 'A'
    if (winnerNorm === bNorm) winnerSide = 'B'

    if (!winnerSide) {
      await ctx.reply(`Победитель "${parsed.winner}" не совпадает с матчем 😼\nДоступно: ${playerA} или ${playerB}`)
      return
    }

    const bo = detectBo(parsed.a, parsed.b)
    if (!bo) {
      await ctx.reply('Счет должен быть BO3 (2-x) или BO5 (3-x) 😼\nПримеры: 2-0, 2-1, 3-0, 3-1, 3-2')
      return
    }

    // Ввод "2-1" мы трактуем как "счет победителя - счет проигравшего"
    const scoreWinner = Math.max(parsed.a, parsed.b)
    const scoreLoser = Math.min(parsed.a, parsed.b)

    // кто что выбрал:
    // taker выбрал chosenSide, maker автоматически получает противоположную сторону
    const takerSide = chosenSide
    const makerSide = otherSide(chosenSide)

    const takerCalc = calcProfit({
      pickSide: takerSide,
      winnerSide,
      scoreWinner,
      scoreLoser,
      oddsA,
      oddsB,
      scope,
    })

    const makerCalc = calcProfit({
      pickSide: makerSide,
      winnerSide,
      scoreWinner,
      scoreLoser,
      oddsA,
      oddsB,
      scope,
    })

    const takerName = getUserLabel(ctx) // текущий отправитель может быть не taker, но имя обновим отдельно ниже
    // имена лучше взять из balances store, но у нас нет гарантии — обновим по факту:
    // (если результат вводит третий человек — баланс всё равно корректно уйдет maker/taker по id)
    const makerLabel = ctx.session.balances?.[String(makerId)]?.name ?? `user ${makerId}`
    const takerLabel = ctx.session.balances?.[String(takerId)]?.name ?? `user ${takerId}`

    // обновим балансные имена, если вводит сам maker/taker
    const senderLabel = getUserLabel(ctx)
    if (ctx.from.id === makerId) ctx.session.balances = { ...(ctx.session.balances ?? {}), [String(makerId)]: { name: senderLabel, balance: (ctx.session.balances?.[String(makerId)]?.balance ?? 0) } }
    if (ctx.from.id === takerId) ctx.session.balances = { ...(ctx.session.balances ?? {}), [String(takerId)]: { name: senderLabel, balance: (ctx.session.balances?.[String(takerId)]?.balance ?? 0) } }

    // применяем дельты
    const makerNew = addToBalance(ctx, makerId, makerCalc.profitTotal, makerLabel)
    const takerNew = addToBalance(ctx, takerId, takerCalc.profitTotal, takerLabel)

    // финалим bet
    ctx.session.step = undefined
    ctx.session.betActive = false

    const winnerName = sideToPlayerName(winnerSide, playerA, playerB)
    const takerPickedName = sideToPlayerName(takerSide, playerA, playerB)
    const makerPickedName = sideToPlayerName(makerSide, playerA, playerB)

    const lines = [
      `✅ Результат принят`,
      `Матч: ${playerA} vs ${playerB}`,
      `Счет: ${winnerName} ${scoreWinner}-${scoreLoser} (${bo})`,
      `Тип пари: ${scopeText(scope)}`,
      `Кэфы: ${playerA} — ${oddsA} | ${playerB} — ${oddsB}`,
      '',
      `👤 Taker (${takerLabel}) взял: ${takerPickedName}`,
      `Карты: ${takerCalc.mapWins}W / ${takerCalc.mapLosses}L`,
      `Профит (карты): ${formatNumber(takerCalc.profitMaps)}`,
      scope === 'MAPS_PLUS_BO' ? `Профит (исход серии): ${formatNumber(takerCalc.profitSeries)}` : undefined,
      `Итого: ${formatNumber(takerCalc.profitTotal)}`,
      `Баланс: ${formatNumber(makerNew)} (maker) / ${formatNumber(takerNew)} (taker)`.replace('maker', makerLabel).replace('taker', takerLabel),
      '',
      `👤 Maker (${makerLabel}) взял: ${makerPickedName}`,
      `Карты: ${makerCalc.mapWins}W / ${makerCalc.mapLosses}L`,
      `Профит (карты): ${formatNumber(makerCalc.profitMaps)}`,
      scope === 'MAPS_PLUS_BO' ? `Профит (исход серии): ${formatNumber(makerCalc.profitSeries)}` : undefined,
      `Итого: ${formatNumber(makerCalc.profitTotal)}`,
    ].filter(Boolean) as string[]

    await ctx.reply(lines.join('\n'), mainMenu())
    return
  }

  // Если не в сценарии — подсказки
  if (ctx.session.betActive) {
    await ctx.reply('Мяу 😼 Есть активное пари. Нажми "✅ Ввести результат" когда матч закончится.', betMenu())
    return
  }

  await ctx.reply('Мяу 😼 Нажми "Создать пари" чтобы начать.', mainMenu())
})

// ===== Выбор типа пари (ТОЛЬКО НЕ maker) =====
bot.action(['BET_SCOPE_MAPS', 'BET_SCOPE_SERIES'], async (ctx) => {
  await ctx.answerCbQuery()

  if (ctx.session.step !== 'WAIT_SCOPE' || !ctx.session.playerA || !ctx.session.playerB) {
    await ctx.reply('Сейчас не выбираем тип пари 😼 Нажми "Создать пари".', mainMenu())
    return
  }

  if (ctx.session.makerId && ctx.from.id === ctx.session.makerId) {
    await ctx.reply('Ты уже задал кэф 😼 Теперь ход второго игрока: он выбирает тип пари и сторону.')
    return
  }

  // сохраняем имя выбирающего
  const balances = ensureBalances(ctx)
  balances[String(ctx.from.id)] = balances[String(ctx.from.id)] ?? { name: getUserLabel(ctx), balance: 0 }
  balances[String(ctx.from.id)].name = getUserLabel(ctx)

  ctx.session.takerId = ctx.from.id
  ctx.session.scope = ctx.callbackQuery.data === 'BET_SCOPE_MAPS' ? 'MAPS_ONLY' : 'MAPS_PLUS_BO'
  ctx.session.step = 'WAIT_SIDE'

  const { playerA, playerB, oddsA, oddsB } = ctx.session

  await ctx.reply(
    `Ок 😼\nТип пари: ${scopeText(ctx.session.scope)}\n\nТеперь выбери сторону:`,
    Markup.inlineKeyboard([
      [Markup.button.callback(`${playerA} (${oddsA})`, 'BET_SIDE_A')],
      [Markup.button.callback(`${playerB} (${oddsB})`, 'BET_SIDE_B')],
    ])
  )
})

// ===== Выбор стороны (ТОЛЬКО taker, и точно не maker) =====
bot.action(['BET_SIDE_A', 'BET_SIDE_B'], async (ctx) => {
  await ctx.answerCbQuery()

  if (ctx.session.step !== 'WAIT_SIDE' || !ctx.session.playerA || !ctx.session.playerB) {
    await ctx.reply('Сейчас нечего выбирать 😼 Нажми "Создать пари".', mainMenu())
    return
  }

  // maker не может выбирать сторону
  if (ctx.session.makerId && ctx.from.id === ctx.session.makerId) {
    await ctx.reply('Мяу 😼 Кэф задавал ты — сторону выбирает другой игрок.')
    return
  }

  // если taker уже определён — только он может нажимать
  if (ctx.session.takerId && ctx.from.id !== ctx.session.takerId) {
    await ctx.reply('Мяу 😼 Сторону выбирает тот, кто начал выбор после кэфа.')
    return
  }

  // если taker не был определён (на всякий) — назначим текущего
  if (!ctx.session.takerId) ctx.session.takerId = ctx.from.id

  // сохраняем имена участников
  const balances = ensureBalances(ctx)
  balances[String(ctx.from.id)] = balances[String(ctx.from.id)] ?? { name: getUserLabel(ctx), balance: 0 }
  balances[String(ctx.from.id)].name = getUserLabel(ctx)

  if (ctx.session.makerId) {
    const mk = String(ctx.session.makerId)
    balances[mk] = balances[mk] ?? { name: `user ${mk}`, balance: 0 }
    // имя maker обновим, когда он что-то нажмет/введет, но баланс и так заведем
  }

  const side = ctx.callbackQuery.data === 'BET_SIDE_A' ? 'A' : 'B'
  ctx.session.chosenSide = side

  const { playerA, playerB, oddsA, oddsB } = ctx.session
  const chosenName = side === 'A' ? playerA : playerB
  const chosenOdds = side === 'A' ? oddsA : oddsB

  // финал мини-flow
  ctx.session.step = undefined
  ctx.session.betActive = true

  await ctx.reply(
    `✅ Пари оформлено!\nМатч: ${playerA} vs ${playerB}\nТип: ${scopeText(ctx.session.scope)}\nКоэффициенты: ${playerA} — ${oddsA} | ${playerB} — ${oddsB}\nВыбрана сторона: ${chosenName} (кэф ${chosenOdds}) 😼\n\nКогда матч закончится — нажми "✅ Ввести результат".`,
    betMenu()
  )
})

bot.launch().then(() => console.log('😼 Bot started'))
console.log('Process started, waiting for updates...')

process.once('SIGINT', () => bot.stop('SIGINT'))
process.once('SIGTERM', () => bot.stop('SIGTERM'))
