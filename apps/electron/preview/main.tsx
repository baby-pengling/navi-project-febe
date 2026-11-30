import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FurMascot3D, type FurMascotOptions } from '../src/renderer/src/components/FurMascot3D'

function Preview() {
  const [options, setOptions] = useState<FurMascotOptions>({ shape: 'blob', primaryColor: '#F04E45', secondaryColor: '#D7FF5E', furLength: .05, furDensity: 120, furDirection: 0, eyeSize: 1, eyeX: 0, eyeY: 0, breathing: true, idle: true })
  const update = (part: Partial<FurMascotOptions>) => setOptions((current) => ({ ...current, ...part }))
  const slider = (label: string, key: 'furLength' | 'furDensity' | 'furDirection' | 'eyeSize' | 'eyeX' | 'eyeY', min: number, max: number, step: number) => <label>{label}<input type="range" min={min} max={max} step={step} value={options[key]} onChange={(event) => update({ [key]: Number(event.target.value) })}/><span>{options[key]}</span></label>
  return <main>
    <section className="stage"><FurMascot3D {...options} /><span className="caption">실시간 셸 퍼 · 가까이서 털 가닥을 확인하세요</span></section>
    <aside><h1>Navi 3D fur preview</h1>
      <label>몸체 모양<select value={options.shape} onChange={(event) => update({ shape: event.target.value as FurMascotOptions['shape'] })}><option value="blob">Blob</option><option value="round">Round</option><option value="tall">Tall</option></select></label>
      <label>주 색상<input type="color" value={options.primaryColor} onChange={(event) => update({ primaryColor: event.target.value })}/></label>
      <label>점 색상<input type="color" value={options.secondaryColor} onChange={(event) => update({ secondaryColor: event.target.value })}/></label>
      {slider('털 길이', 'furLength', .025, .16, .005)}{slider('털 밀도', 'furDensity', 35, 150, 1)}{slider('털 방향', 'furDirection', -1, 1, .05)}
      {slider('눈 크기', 'eyeSize', .6, 1.5, .05)}{slider('눈 가로 위치', 'eyeX', -.08, .08, .01)}{slider('눈 높이', 'eyeY', -.12, .12, .01)}
      <label>숨쉬기<input type="checkbox" checked={options.breathing} onChange={(event) => update({ breathing: event.target.checked })}/></label>
      <label>기본 움직임<input type="checkbox" checked={options.idle} onChange={(event) => update({ idle: event.target.checked })}/></label>
    </aside>
  </main>
}

const style = document.createElement('style')
style.textContent = `*{box-sizing:border-box}body{margin:0;font:14px system-ui;color:#24242a;background:#f7f7f8}main{display:grid;grid-template-columns:minmax(0,1fr) 300px;min-height:100vh}.stage{height:100vh;position:relative;background:#fff}.caption{position:absolute;bottom:24px;left:24px;color:#777}aside{padding:28px;display:flex;flex-direction:column;gap:14px}h1{font-size:20px;margin:0 0 10px}label{display:grid;grid-template-columns:88px 1fr auto;gap:8px;align-items:center}input[type=range]{width:100%}select{padding:6px}@media(max-width:800px){main{grid-template-columns:1fr}.stage{height:65vh}aside{height:auto}}`
document.head.appendChild(style)
createRoot(document.getElementById('root')!).render(<Preview />)
