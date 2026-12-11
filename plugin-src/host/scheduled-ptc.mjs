import { randomUUID } from 'node:crypto';

function missingTool(result, name) {
  if (!result.isError || result.error.info?.code !== 'UNKNOWN_TOOL') return false;
  const missing = `unknown tool "${name}"`;
  return result.error.message === missing || result.error.message.startsWith(missing + ': ');
}

export function scheduledPtcIntegration(ctx) {
  const library = () => {
    const service = ctx.get('ptcWorkLibrary');
    return service?.version === 1 ? service : undefined;
  };
  return {
    available: () => library() !== undefined,
    catalog: () => library()?.catalog(),
    prepare(agent, script) {
      const provider = library();
      if (!provider) throw new Error('Scheduled scripts require DSH-PTCWork 0.2.1 or later in this profile.');
      const saved = provider.resolve(agent, script.project, script.name);
      return {
        revision: saved.revision,
        async run(signal) {
          const tools = agent.ctx.get('tools');
          const args = JSON.stringify({
            script: saved.name, project: saved.project, expectedRevision: saved.revision,
            description: saved.description,
          });
          async function execute(name) {
            signal.throwIfAborted();
            const id = randomUUID();
            const { results } = await tools.execute({
              agent, signal, calls: [{ type: 'tool-call', id, name, arguments: args }],
            });
            const result = results.find((entry) => entry.callId === id)?.result;
            if (!result) throw new Error('PTC executor returned no result.');
            return result;
          }
          let name = tools.executable('ptc_run', agent) ? 'ptc_run' : 'run_code';
          let result = await execute(name);
          // A registered ptc_run can be visible to a PTC preset yet unavailable
          // as a top-level call. Retry only when the outer tool was not dispatched.
          if (name === 'ptc_run' && missingTool(result, name)) {
            name = 'run_code';
            result = await execute(name);
          }
          if (missingTool(result, name)) {
            throw new Error('The target session preset must use the DSH-PTCWork executor or enable ptc_run from DSH-PTCWork 0.2.2 or later.');
          }
          if (result.isError) throw new Error(result.error.message.slice(0, 4000));
          return result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n').slice(0, 4000);
        },
      };
    },
  };
}
