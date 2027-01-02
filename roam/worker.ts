import {
	contribute,
	defineFacet,
	reportError,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import {
	type Extension,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ocsiPiPlugin } from "./plugin.ts";
import { RoamMemory } from "./runtime.ts";

export default defineFacet((host) => {
	contribute(host, ocsiPiPlugin.id("runtime"), (self) => {
		const worker = self.registry(WorkerRuntime).value;
		const harness = self.registry(SessionHarness);
		const extensions = self.writable<readonly Extension[]>([]);
		self.contribute(HarnessPlugins, extensions);
		const memory = new RoamMemory(worker, (tools) => {
			extensions.set([{ ...memory.extension, tools }]);
		});
		extensions.set([memory.extension]);
		self.onLive(async (context) => {
			const unregisterEnd = worker.atEnd(() => memory.close());
			try {
				await memory.start();
				const opened = await harness.watch(context);
				try {
					opened.start(async () => {
						if (opened.value !== undefined)
							memory.attachHarness(opened.value.durable);
					});
					if (opened.value !== undefined)
						memory.attachHarness(opened.value.durable);
					await untilAborted(context);
				} finally {
					await opened.stop();
				}
			} catch (error) {
				if (context.abortSignal?.aborted !== true) {
					reportError("ocsi-pi: the memory worker failed", error, context);
				}
				await untilAborted(context).catch(() => {});
			} finally {
				unregisterEnd();
				await memory.close();
			}
		});
	});
});
