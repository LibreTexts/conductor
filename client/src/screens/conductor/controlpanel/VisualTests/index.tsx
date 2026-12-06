import { useEffect, useState } from 'react';
import { Redirect } from 'react-router-dom';
import axios from 'axios';
import { Accordion, Badge, Breadcrumb, Button, Switch, Text } from '@libretexts/davis-react';
import { IconCamera, IconDeviceDesktop, IconDeviceMobile, IconLock, IconArrowRight } from '@tabler/icons-react';
import { useTypedSelector } from '../../../../state/hooks';
import useDocumentTitle from '../../../../hooks/useDocumentTitle';
import { VISUAL_STEPS, captureCount, defaultVisualConfig, parseVisualConfig, type VisualStepID, type VisualTestConfig } from '../../../../../../shared/visual-test-config';
import FlowSection from './FlowSection';

type Revision = { _id: string; config: VisualTestConfig; createdAt: string; author: string };
type Metadata = { defaults: VisualTestConfig; revisions: Revision[]; runner: { configured: boolean; refs: string[] } };

export default function VisualTests() {
  useDocumentTitle('LibreTexts Conductor | Visual Tests');
  const user = useTypedSelector(s => s.user);
  if (!user?.uuid) return <Text>Loading account…</Text>;
  if (!user.isSuperAdmin) return <Redirect to="/home" />;
  return <VisualTestEditor />;
}

// This screen edits coverage only. Fixtures and viewport sizes stay with the test suite.
function withFixedSettings(value: VisualTestConfig): VisualTestConfig {
  return { ...defaultVisualConfig(), steps: parseVisualConfig(value).steps };
}

export function VisualTestEditor() {
  const [config, setConfig] = useState(defaultVisualConfig);
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [saved, setSaved] = useState<Revision | null>(null);
  const [ref, setRef] = useState('staging');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [runURL, setRunURL] = useState('');
  const count = captureCount(config);
  const dirty = JSON.stringify(config) !== JSON.stringify(saved?.config || defaultVisualConfig());

  useEffect(() => {
    let active = true;
    axios.get('/visual-tests').then(({ data }) => {
      if (data.err) throw new Error(data.errMsg);
      if (!active) return;
      setMetadata(data);
      setRef(data.runner.refs[0] || 'staging');
    }).catch(() => {
      if (active) setError('Saved selections could not be loaded. Refresh to try again.');
    });
    return () => { active = false; };
  }, []);

  function updateFlow(id: VisualStepID, value: boolean) {
    setConfig(c => ({ ...c, steps: { ...c.steps, [id]: { ...c.steps[id], enabled: value } } }));
    setMessage('');
  }
  function updateCapture(id: VisualStepID, value: boolean) {
    setConfig(c => {
      const steps = { ...c.steps, [id]: { enabled: true, snapshot: value } };
      // A parent screenshot can be off while its child still uses the page.
      let step = VISUAL_STEPS.find(s => s.id === id)!;
      while ('parent' in step) {
        const parent = step.parent;
        steps[parent] = { ...steps[parent], enabled: true };
        step = VISUAL_STEPS.find(s => s.id === parent)!;
      }
      return { ...c, steps };
    });
    setMessage('');
  }
  async function perform(run: boolean) {
    setBusy(true); setError(''); setMessage('');
    try {
      let revision = saved;
      if (dirty || !revision) {
        const { data } = await axios.post('/visual-tests', { config: parseVisualConfig(config) });
        if (data.err) throw new Error(data.errMsg);
        revision = data.revision as Revision;
        setSaved(revision);
        setMetadata(m => m && ({ ...m, revisions: [revision!, ...m.revisions].slice(0, 30) }));
      }
      if (run) {
        const { data } = await axios.post('/visual-tests/runs', { revisionID: revision._id, ref });
        if (data.err) throw new Error(data.errMsg);
        setRunURL(data.runURL);
        setMessage('Run requested. Follow its progress using the link below.');
      } else setMessage('Selection saved. You can restore it from Saved selections.');
    } catch (e) {
      setError(axios.isAxiosError(e) ? e.response?.data?.errMsg || 'The request failed. Please try again.' : (e as Error).message);
    } finally { setBusy(false); }
  }

  return <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-10">
    <Breadcrumb aria-label="Page navigation"><Breadcrumb.Item href="/controlpanel">Control Panel</Breadcrumb.Item><Breadcrumb.Item isCurrent>Visual Tests</Breadcrumb.Item></Breadcrumb>
    <div className="my-6 flex flex-wrap items-start justify-between gap-4">
      <div><h1 className="m-0 text-3xl font-semibold tracking-tight text-gray-900">Visual Tests</h1><p className="mb-0 mt-2 text-sm text-gray-500">Choose the screens Percy captures in each flow.</p></div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy || !metadata || (!dirty && !!saved)} onClick={() => perform(false)}>Save selection</Button>
        {metadata?.runner.configured && <Button disabled={busy || !count} onClick={() => perform(true)}>Run tests</Button>}
      </div>
    </div>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {message && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-700">{message}</p>}
    {runURL && <p><a href={runURL} target="_blank" rel="noreferrer">View test run ↗</a></p>}

    <div className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-gray-200 bg-white px-5 py-4 text-sm text-gray-600">
      <span className="flex items-center gap-2 font-medium text-gray-900"><IconCamera size={18} aria-hidden="true" />{count} screenshots</span>
      <span className="flex items-center gap-2"><IconDeviceMobile size={17} aria-hidden="true" />Mobile</span>
      <span className="flex items-center gap-2"><IconDeviceDesktop size={17} aria-hidden="true" />Desktop</span>
      <span className="text-xs text-gray-500">Fixed sample data</span>
      {dirty && <Badge label="Unsaved changes" variant="warning" size="sm" />}
    </div>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-gray-100 px-4 py-3">
      <div className="flex items-center gap-2 text-sm text-gray-600"><IconLock size={16} aria-hidden="true" /><span>Sign in <IconArrowRight className="mx-1 inline" size={14} aria-hidden="true" /> Home <span className="text-gray-400">· Always runs first</span></span></div>
      <Switch label="Capture sign-in screen" checked={config.steps.login.enabled && config.steps.login.snapshot} onChange={value => updateCapture('login', value)} disabled={busy} size="sm" />
    </div>
    <p className="mb-4 text-xs text-gray-500">Switch off a screenshot to skip its capture. Required navigation still runs.</p>
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
      <FlowSection id="books" number="01" title="Books" description="Catalog → book details" config={config} busy={busy} onFlowChange={updateFlow} onCaptureChange={updateCapture} />
      <FlowSection id="projects" number="02" title="Projects" description="Project → timeline → peer review" config={config} busy={busy} onFlowChange={updateFlow} onCaptureChange={updateCapture} />
    </div>
    <div className="my-5 flex flex-wrap items-center justify-between gap-3">
      <p className="m-0 text-xs text-gray-500">Each flow starts and ends at Home.</p>
      <Button variant="secondary" size="sm" disabled={busy} onClick={() => { setConfig(defaultVisualConfig()); setSaved(null); setMessage('Default coverage restored.'); }}>Reset to defaults</Button>
    </div>
    <div className="border-t border-gray-200 py-4 text-xs text-gray-500">
      <p className="mb-1 mt-0">Saving keeps a reusable selection for manual runs. Automatic PR checks continue to use the coverage in the repository.</p>
      {metadata && !metadata.runner.configured && <p className="m-0">Running tests from this page is not connected yet.</p>}
      {metadata?.runner.configured && <label className="mt-3 flex items-center gap-3">Run on branch<select className="rounded-md border border-gray-200 bg-white p-2 text-sm" value={ref} disabled={busy} onChange={e => setRef(e.target.value)}>{metadata.runner.refs.map(r => <option key={r}>{r}</option>)}</select></label>}
    </div>
    <Accordion variant="bordered" size="sm">
      <Accordion.Item>
        <Accordion.Trigger>Saved selections ({metadata?.revisions.length || 0})</Accordion.Trigger>
        <Accordion.Panel>
          {!metadata?.revisions.length && <p className="text-sm text-gray-500">Save a selection to reuse it later.</p>}
          {metadata?.revisions.map(revision => <div key={revision._id} className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 py-3">
            <span className="text-sm text-gray-600">{new Date(revision.createdAt).toLocaleString()}</span>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => {
              try { setConfig(withFixedSettings(revision.config)); setSaved(revision); setError(''); setMessage('Saved selection restored.'); }
              catch (e) { setError((e as Error).message); }
            }}>Restore {revision._id.slice(-8)}</Button>
          </div>)}
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  </main>;
}
