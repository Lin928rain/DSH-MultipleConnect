import { randomUUID } from 'node:crypto';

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
          const id = randomUUID();
          const { results } = await tools.execute({
            agent, signal,
            calls: [{
              type: 'tool-call', id, name: 'run_code',
              arguments: JSON.stringify({
                script: saved.name, project: saved.project, expectedRevision: saved.revision,
                description: saved.description,
              }),
            }],
          });
          const result = results.find((entry) => entry.callId === id)?.result;
          if (!result) throw new Error('PTC executor returned no result.');
          if (result.isError) {
            const error = result.error;
            if (error.info?.code === 'UNKNOWN_TOOL') {
              throw new Error('The target session preset must use the DSH-PTCWork executor.');
            }
            throw new Error(error.message.slice(0, 4000));
          }
          return result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n').slice(0, 4000);
        },
      };
    },
  };
}
