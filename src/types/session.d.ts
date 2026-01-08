import 'telegraf'

type BetDraft = {
  matchTitle?: string
  p1?: string
  p2?: string
  underdog?: 'P1' | 'P2'
  odds?: number
}

declare module 'telegraf' {
  interface Context {
    session?: {
      step?: 'MATCH' | 'UNDERDOG' | 'ODDS' | null
      betDraft?: BetDraft
    }
  }
}
