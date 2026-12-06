import { Accordion, Badge, Switch } from '@libretexts/davis-react';
import { IconArrowRight, IconHome } from '@tabler/icons-react';
import { VISUAL_STEPS, type VisualStepID, type VisualTestConfig } from '../../../../../../shared/visual-test-config';

type Props = {
  id: 'books' | 'projects';
  number: string;
  title: string;
  description: string;
  config: VisualTestConfig;
  busy: boolean;
  onFlowChange: (id: VisualStepID, value: boolean) => void;
  onCaptureChange: (id: VisualStepID, value: boolean) => void;
};

/** A reusable Davis composition for a flow and its screenshot checkpoints. */
export default function FlowSection({ id, number, title, description, config, busy, onFlowChange, onCaptureChange }: Props) {
  const steps = VISUAL_STEPS.filter(step => step.id.startsWith(`${id}.`));
  const selected = steps.filter(step => config.steps[step.id].snapshot && config.steps[step.id].enabled).length;
  const enabled = config.steps[id].enabled;
  return <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm" aria-label={`${title} flow`}>
    <div className="flex items-center gap-3 border-b border-gray-100 px-5 py-4">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-sm font-semibold text-blue-700">{number}</span>
      <h2 className="m-0 flex-1 text-lg font-semibold text-gray-900">{title}</h2>
      <Switch label={`Enable ${title}`} checked={enabled} onChange={value => onFlowChange(id, value)} disabled={busy} size="sm" />
    </div>
    <Accordion variant="flush">
      <Accordion.Item defaultOpen>
        <Accordion.Trigger className="!px-4 sm:!px-5">
          <span className="flex w-full flex-wrap items-center justify-between gap-2 text-left">
            <span className="text-sm font-normal text-gray-500">{description}</span>
            <Badge label={enabled ? `${selected} of ${steps.length} selected` : 'Skipped'} variant={enabled ? 'primary' : 'default'} size="sm" />
          </span>
        </Accordion.Trigger>
        <Accordion.Panel className="!px-4 sm:!px-5">
          <div className="mb-3 flex items-center gap-2 text-xs text-gray-500"><IconHome size={14} aria-hidden="true" /> Home <IconArrowRight size={14} aria-hidden="true" /> {title}</div>
          <div className={enabled ? '' : 'opacity-50'}>
            {steps.map(step => {
              const nested = 'parent' in step && step.parent !== id;
              return <div key={step.id} className={`border-t border-gray-100 py-3 ${nested ? 'ml-4 border-l pl-4' : ''}`}>
                <Switch label={step.label} labelPosition="left" className="w-full justify-between" size="sm"
                  checked={config.steps[step.id].snapshot && config.steps[step.id].enabled}
                  disabled={busy || !enabled} onChange={value => onCaptureChange(step.id, value)} />
              </div>;
            })}
          </div>
          <div className="mt-3 flex items-center gap-2 border-t border-dashed border-gray-200 pt-3 text-xs text-gray-500"><IconArrowRight size={14} aria-hidden="true" /><IconHome size={14} aria-hidden="true" /> Return to Home</div>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  </section>;
}
