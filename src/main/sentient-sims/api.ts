import express, { json } from 'express';
import electron from 'electron';
import log from 'electron-log';
import { modOutOfDate } from './controllers/VersionController';
import { DebugController } from './controllers/DebugController';
import { startWebSocketServer } from './websocketServer';
import { WebsocketController } from './controllers/WebsocketController';
import { ApiContext } from './services/ApiContext';

export function runApi(ctx: ApiContext) {
  const expressApp = express();
  expressApp.use(json({ limit: 52428800 }));

  expressApp.get('/debug/health', DebugController.appHealthCheck);
  expressApp.get('/debug/test-ai', ctx.controller.debug.healthCheckGenerationService);
  expressApp.post('/debug/send-logs', ctx.controller.debug.sendDebugLogs);
  expressApp.post('/debug/interaction', ctx.controller.debug.sendBugReport);

  expressApp.post('/ai/v2/generate', ctx.controller.ai.sentientSimsGenerate);
  expressApp.post('/ai/v2/event/interaction', ctx.controller.ai.interactionEvent);
  expressApp.post('/ai/v2/event/interaction/prefetch', ctx.controller.ai.interactionPrefetch);
  expressApp.post('/ai/v2/event/interaction/claim', ctx.controller.ai.interactionClaim);
  expressApp.post('/ai/v2/event/interaction/finalize', ctx.controller.ai.interactionFinalize);
  expressApp.post('/ai/v2/event/interaction/cancel', ctx.controller.ai.interactionCancel);
  expressApp.post('/ai/v2/event/directed-scene', ctx.controller.ai.directedSceneEvent);
  expressApp.post('/ai/v2/event/classification', ctx.controller.ai.classificationEvent);
  expressApp.post('/ai/v2/event/buff', ctx.controller.ai.buffDescription);
  expressApp.post('/ai/v3/event/buff', ctx.controller.ai.buffEvent);
  expressApp.post('/ai/v2/image/generate', ctx.controller.ai.generateImage);
  expressApp.get('/ai/v2/models', ctx.controller.ai.getModels);
  expressApp.get('/ai/v2/tts', ctx.controller.ai.tts);

  expressApp.get('/files/last-exception', ctx.controller.file.getLastExceptionFiles);
  expressApp.delete('/files/last-exception', ctx.controller.file.deleteLastExceptionFiles);
  expressApp.get('/files/:filename', ctx.controller.assets.getAssetsFile);

  expressApp.get('/settings/app/:appSetting', ctx.controller.settings.getSetting);
  expressApp.post('/settings/app/:appSetting', ctx.controller.settings.updateSetting);
  expressApp.get('/settings/app/:appSetting/reset', ctx.controller.settings.resetSetting);

  expressApp.get('/versions/mod', ctx.controller.version.getModVersion);
  expressApp.get('/versions/app', ctx.controller.version.getAppVersion);
  expressApp.get('/versions/game', ctx.controller.version.getGameVersion);

  expressApp.post('/update/mod', ctx.controller.update.updateMod);
  expressApp.get('/update/game-running', ctx.controller.update.gameRunning);
  expressApp.get('/update/game-signing', ctx.controller.update.gameSigningStatus);
  expressApp.post('/update/game-signing', ctx.controller.update.signGame);

  expressApp.get('/participants', ctx.controller.participants.getAllParticipants);
  expressApp.get('/participants/:participantId', ctx.controller.participants.getParticipant);
  expressApp.post('/participants/:participantId', ctx.controller.participants.updateParticipant);
  expressApp.delete('/participants/:participantId', ctx.controller.participants.deleteParticipant);

  expressApp.get('/locations', ctx.controller.locations.getAllLocations);
  expressApp.get('/locations/default', ctx.controller.locations.getDefaultLocations);
  expressApp.get('/locations/modified', ctx.controller.locations.getModifiedLocations);
  expressApp.get('/locations/:locationId', ctx.controller.locations.getLocation);
  expressApp.post('/locations', ctx.controller.locations.updateLocation);
  expressApp.post('/locations/:locationId/describe', ctx.controller.locations.describeLocation);
  expressApp.post('/locations/online', ctx.controller.locations.publishLocation);
  expressApp.delete('/locations/online/:locationId', ctx.controller.locations.unpublishLocation);
  expressApp.delete('/locations/:locationId', ctx.controller.locations.deleteLocation);

  expressApp.get('/paintings', ctx.controller.paintings.getPaintingsManifest);
  expressApp.post('/paintings/mount', ctx.controller.paintings.installMount);
  expressApp.get('/paintings/:instanceId/texture', ctx.controller.paintings.getPaintingTexture);
  expressApp.get('/paintings/:instanceId/png', ctx.controller.paintings.getPaintingPng);

  expressApp.get('/memories/today', ctx.controller.memories.getToday);
  expressApp.get('/memories/:memoryId', ctx.controller.memories.getMemory);
  expressApp.get('/memories', ctx.controller.memories.getMemories);
  expressApp.post('/memories/:memoryId', ctx.controller.memories.updateMemory);
  expressApp.post('/memories', ctx.controller.memories.createMemory);
  expressApp.delete('/memories/:memoryId', ctx.controller.memories.deleteMemory);
  expressApp.delete('/memories', ctx.controller.memories.deleteAllMemories);

  expressApp.get('/patreon-redirect', ctx.controller.patreon.handleRedirect);
  expressApp.get('/billing/return', ctx.controller.billing.handleReturn);
  expressApp.get('/login/callback', ctx.controller.login.handleRedirect);

  expressApp.get('/db/load/:sessionId', modOutOfDate);
  expressApp.get('/db/save/:sessionId', modOutOfDate);

  expressApp.post('/db/load', ctx.controller.db.loadDatabase);
  expressApp.post('/db/save', ctx.controller.db.saveDatabase);
  expressApp.get('/db/unload', ctx.controller.db.unloadDatabase);
  expressApp.get('/db/list', ctx.controller.db.getSaveGames);

  expressApp.get('/animations/all', ctx.controller.animations.getAllAnimations);

  expressApp.get('/animations', ctx.controller.animations.getAnimations);
  expressApp.get('/animations/nsfw-enabled', ctx.controller.animations.isNsfwEnabled);
  expressApp.post('/animations', ctx.controller.animations.setAnimation);
  expressApp.delete('/animations', ctx.controller.animations.deleteAnimation);

  expressApp.post('/animations/save-locally', ctx.controller.animations.saveAnimationLocally);
  expressApp.delete('/animations/local', ctx.controller.animations.deleteLocalAnimation);

  expressApp.get('/interactions/ignored', ctx.controller.interactionDescription.getIgnoredInteractions);

  expressApp.get('/interactions/all', ctx.controller.interactionDescription.getAllInteractions);

  expressApp.get('/interactions/semantic-search', ctx.controller.interactionDescription.semanticSearchInteractions);

  expressApp.get('/traits', ctx.controller.mapping.getTraits);
  expressApp.get('/traits/unmapped', ctx.controller.mapping.getUnmappedTraits);
  expressApp.post('/traits/export', ctx.controller.mapping.exportTraits);
  expressApp.get('/moods', ctx.controller.mapping.getMoods);
  expressApp.get('/moods/unmapped', ctx.controller.mapping.getUnmappedMoods);
  expressApp.post('/mappings/review', ctx.controller.mapping.reviewMapping);

  expressApp.post('/interactions/save-locally', ctx.controller.interactionDescription.saveInteractionLocally);
  expressApp.delete('/interactions/local', ctx.controller.interactionDescription.deleteLocalInteraction);

  expressApp.post('/interactions', ctx.controller.interactionDescription.updateInteraction);
  expressApp.delete('/interactions', ctx.controller.interactionDescription.deleteInteraction);
  expressApp.get('/voice/phonemize', ctx.controller.voice.phonemize);
  expressApp.get('/voice/elevenlabs/voices', ctx.controller.voice.getElevenLabsVoices);
  expressApp.post('/voice/elevenlabs/voices/refresh', ctx.controller.voice.refreshElevenLabsVoices);
  expressApp.get('/websocket/isconnected', new WebsocketController().isConnected);
  expressApp.get('/announcements', ctx.controller.news.getNews);

  expressApp.get('/options/status', ctx.controller.options.getOptionsStatus);
  expressApp.post('/options/fix', ctx.controller.options.fixOptions);
  expressApp.post('/options/detect-mods', ctx.controller.options.detectModsDirectory);

  expressApp.post('/cognition/outcome', ctx.controller.cognition.postOutcome);
  expressApp.post('/cognition/perception', ctx.controller.cognition.postPerception);
  expressApp.post('/cognition/sleep-boundary', ctx.controller.cognition.postSleepBoundary);
  expressApp.post('/cognition/debug/enqueue', ctx.controller.cognition.debugEnqueue);
  expressApp.post('/cognition/debug/perception', ctx.controller.cognition.debugRequestPerception);

  expressApp.post('/cognition/state', ctx.controller.simState.postState);
  expressApp.post('/cognition/dossier', ctx.controller.dossier.postDossier);

  // Phase 3.1 H4: the semantic facts, readable and correctable. The explain and path
  // routes are the provenance surface the watches and the MCP tools ask through.
  expressApp.get('/facts/predicates', ctx.controller.simFacts.getPredicates);
  expressApp.get('/facts/:factId/explain', ctx.controller.simFacts.getExplain);
  expressApp.get('/sims/:id/facts', ctx.controller.simFacts.getFacts);
  expressApp.get('/sims/:id/facts/path/:otherId', ctx.controller.simFacts.getFactPath);
  expressApp.post('/sims/:id/facts', ctx.controller.simFacts.addFact);
  expressApp.put('/sims/:id/facts/:factId', ctx.controller.simFacts.editFact);
  expressApp.delete('/sims/:id/facts/:factId', ctx.controller.simFacts.retireFact);

  // The build tiers' routes, after every core route (release 4.5)
  for (const tier of ctx.tiers) {
    tier.routes?.(expressApp, ctx);
  }

  // Loopback only: the mod and the renderer are on this machine, nothing else should reach it
  const server = expressApp.listen(ctx.port, '127.0.0.1', () => {
    log.info(`Server is running on port ${ctx.port}`);
  });

  // Without this handler a failed bind is an unhandled 'error' event: the process keeps
  // running with a window but no API, which players see as a blank app.
  server.on('error', (err: NodeJS.ErrnoException) => {
    log.error(`API server error on port ${ctx.port}`, err);
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
      // In tests (ELECTRON_RUN_AS_NODE) dialog is not initialized; skip the popup.
      (electron as Partial<typeof electron>).dialog?.showErrorBox(
        'Sentient Sims could not start its local server',
        `Port ${ctx.port} could not be opened (${err.code}). The app and the game cannot communicate without it.\n\n` +
          'Another program or a stuck copy of this app may be using the port. ' +
          'Close other copies of the app (check Task Manager), or restart your computer, then reopen the app.',
      );
    }
  });

  return server;
}

export function runWebSocketServer(ctx: ApiContext) {
  startWebSocketServer(ctx);
}
