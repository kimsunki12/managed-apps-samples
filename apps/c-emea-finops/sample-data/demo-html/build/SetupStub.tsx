import { Notice, Panel } from '@repo/src/components/ui.tsx'

export function SetupTab(_props: { onChanged: () => void }) {
  return (
    <main className="page">
      <Panel title="Setup" sub="Sample data demo">
        <Notice kind="info">
          This offline demo uses built-in sample data. In the live app, Setup creates the SharePoint site lists (one data list and one inputs list per entity, plus the organization-wide lists) and connects the
          app to them.
        </Notice>
      </Panel>
    </main>
  )
}
