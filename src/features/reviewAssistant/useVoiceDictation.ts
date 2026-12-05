import { useCallback, useEffect, useRef, useState } from 'react'

interface SpeechRecognitionAlternativeLike {
  transcript: string
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  0?: SpeechRecognitionAlternativeLike
}

interface SpeechRecognitionEventLike {
  resultIndex: number
  results: ArrayLike<SpeechRecognitionResultLike>
}

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as Record<string, unknown>
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
  return typeof ctor === 'function' ? (ctor as SpeechRecognitionCtor) : null
}

/** 轻量中文语音速记 Hook，在不支持的环境中优雅提示而不崩溃。 */
export function useVoiceDictation(onAppendText: (text: string) => void) {
  const supported = Boolean(getSpeechRecognitionCtor())
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const [error, setError] = useState('')
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const appendRef = useRef(onAppendText)
  appendRef.current = onAppendText

  const stop = useCallback(() => {
    try {
      recognitionRef.current?.stop()
    } catch {
      // ignore
    }
    recognitionRef.current = null
    setListening(false)
    setInterim('')
  }, [])

  const toggle = useCallback(() => {
    if (listening) {
      stop()
      return
    }
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) {
      setError('当前运行环境暂不支持系统语音听写，请直接打字或使用系统听写快捷键。')
      return
    }
    setError('')
    try {
      const rec = new Ctor()
      rec.lang = 'zh-CN'
      rec.continuous = true
      rec.interimResults = true
      rec.onresult = event => {
        let finalText = ''
        let liveText = ''
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i]
          const transcript = res[0]?.transcript ?? ''
          if (res.isFinal) finalText += transcript
          else liveText += transcript
        }
        setInterim(liveText)
        if (finalText.trim()) appendRef.current(finalText.trim())
      }
      rec.onerror = ev => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setError('未获得麦克风权限，请在系统设置中允许 Atlas 使用麦克风。')
        } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
          setError('语音听写未能启动，请检查网络与麦克风，或使用系统听写功能。')
        }
        setListening(false)
        setInterim('')
      }
      rec.onend = () => {
        setListening(false)
        setInterim('')
        recognitionRef.current = null
      }
      recognitionRef.current = rec
      rec.start()
      setListening(true)
    } catch {
      setError('无法启动语音听写，请检查系统麦克风权限。')
      setListening(false)
    }
  }, [listening, stop])

  useEffect(() => () => stop(), [stop])

  return { supported, listening, interim, error, clearError: () => setError(''), toggle, stop }
}
