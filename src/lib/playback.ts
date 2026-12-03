export type PlaybackPlan =
  | { type: 'progressive' | 'hls'; src: string; sessionId?: string; mode?: never; referer?: string | null; rewriteUrl?: string }
  | { mode: 'mpegts'; src: string; type?: 'mpegts'; sessionId?: never }
  | { mode: 'external'; src: string; type?: 'external'; sessionId?: never };
