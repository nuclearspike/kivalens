import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, PieChart, Pie, Cell } from 'recharts'
import type { ChartSpec } from '../../api/aiChat'
import { useI18n } from '../../i18n'

const CHART_COLORS = ['#2C8C5E', '#5BA882', '#8AC4A6', '#1f6b46', '#3a9e6d', '#7bbf9b', '#b9dfca', '#155138']

// Pie slice labels = the category NAME (recharts' default/string label shows the
// value). Custom renderer reads name from props (payload fallback for v3).
type PieLabelProps = { x?: number; y?: number; textAnchor?: string; name?: string; payload?: { name?: string } }
function renderPieLabel(p: PieLabelProps) {
  const name = p.name ?? p.payload?.name ?? ''
  if (!name) return null
  return (
    <text
      x={p.x}
      y={p.y}
      textAnchor={(p.textAnchor as 'start' | 'middle' | 'end') ?? 'middle'}
      dominantBaseline="central"
      fontSize={11}
      fill="#15352b"
    >
      {name}
    </text>
  )
}

export default function Chart({ spec, height }: { spec: ChartSpec; height: number }) {
  const { sector } = useI18n()
  const data = spec.data.slice(0, 12).map((item) => ({ ...item, name: sector(item.name) }))
  return (
    <ResponsiveContainer width="100%" height={height}>
      {spec.type === 'pie' ? (
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="name" outerRadius={70} label={renderPieLabel} labelLine>
            {data.map((_, i) => (
              <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
            ))}
          </Pie>
          <Tooltip />
        </PieChart>
      ) : (
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 4 }}>
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11 }} />
          <Tooltip />
          <Bar dataKey="value" fill="var(--kl-green)" radius={[0, 4, 4, 0]} />
        </BarChart>
      )}
    </ResponsiveContainer>
  )
}
