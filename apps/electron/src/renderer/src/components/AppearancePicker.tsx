import { F, T } from '@/lib/theme'
import { COLOR_PAIRS, SHAPES, TEXTURES, type AgentAppearance } from '@/lib/appearance'
import { HStack, NaviMascot, VStack } from './core'

const COLOR_NAMES = { purple: '보라', coral: '코랄', blue: '파랑', mint: '민트', yellow: '노랑', pink: '분홍', teal: '청록', red: '빨강', orange: '주황', lavender: '라벤더', magenta: '자홍', cream: '크림', aqua: '아쿠아', lime: '연두' }
const TEXTURE_NAMES = { basic: 'Basic', jelly: 'Jelly', fluffy: 'Fluffy', glow: 'Glow', clay: 'Clay', ice: 'Ice', gem: 'Gem', icecream: 'Ice cream', knit: 'Knit', donut: 'Donut', metal: 'Metal', balloon: 'Balloon' }

export function AppearancePicker({ value, onChange }: { value: AgentAppearance; onChange: (value: AgentAppearance) => void }) {
  const pair = COLOR_PAIRS.find((item) => item.id === value.color) ?? COLOR_PAIRS[0]
  return <VStack spacing={18}>
    <HStack spacing={16} style={{ justifyContent: 'center', background: T.cardWhite, border: `1px solid ${T.border}`, borderRadius: 16, padding: 18 }}>
      <NaviMascot width={150} shape={value.shape} texture={value.texture} main={pair.main} dot={pair.dot} />
    </HStack>
    <VStack spacing={8}>
      <span style={{ ...F.title(14), color: T.ink }}>모양 선택</span>
      <div className="scroll" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
        {SHAPES.map((shape) => <button key={shape} type="button" aria-label={`${shape} 모양`} aria-pressed={value.shape === shape} onClick={() => onChange({ ...value, shape })} style={{ minWidth: 0, padding: '7px 2px', borderRadius: 10, border: `2px solid ${value.shape === shape ? pair.main : T.border}`, background: value.shape === shape ? T.cardWhite : T.itemBackground, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}><NaviMascot width={42} shape={shape} texture={value.texture} main={pair.main} dot={pair.dot} /><span style={{ ...F.body(10, 'bold'), color: T.grayText }}>{shape}</span></button>)}
      </div>
    </VStack>
    <VStack spacing={8}>
      <span style={{ ...F.title(14), color: T.ink }}>재질 선택</span>
      <div className="scroll" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, maxHeight: 235, overflowY: 'auto' }}>
        {TEXTURES.map((texture) => <button key={texture} type="button" aria-label={`${TEXTURE_NAMES[texture]} 재질`} aria-pressed={value.texture === texture} onClick={() => onChange({ ...value, texture })} style={{ minWidth: 0, padding: '8px 2px', borderRadius: 10, border: `2px solid ${value.texture === texture ? pair.main : T.border}`, background: value.texture === texture ? T.cardWhite : T.itemBackground, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}><NaviMascot width={48} shape={value.shape} texture={texture} main={pair.main} dot={pair.dot} /><span style={{ ...F.body(10), color: T.grayText }}>{TEXTURE_NAMES[texture]}</span></button>)}
      </div>
    </VStack>
    <VStack spacing={8}>
      <span style={{ ...F.title(14), color: T.ink }}>색상 선택</span>
      <HStack spacing={8} style={{ flexWrap: 'wrap' }}>
        {COLOR_PAIRS.map((item) => <button key={item.id} type="button" aria-label={`${COLOR_NAMES[item.id]} 색상`} aria-pressed={value.color === item.id} onClick={() => onChange({ ...value, color: item.id })} style={{ width: 42, height: 42, borderRadius: '50%', border: `2px solid ${value.color === item.id ? item.main : 'transparent'}`, padding: 3, flexShrink: 0 }}><span style={{ position: 'relative', display: 'block', width: '100%', height: '100%', borderRadius: '50%', background: item.main }}><span style={{ position: 'absolute', right: -2, bottom: -2, width: 13, height: 13, borderRadius: '50%', background: item.dot, border: '1px solid #fff' }} /></span></button>)}
      </HStack>
    </VStack>
  </VStack>
}
