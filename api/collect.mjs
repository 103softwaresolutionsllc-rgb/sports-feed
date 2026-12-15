/**
 * Vercel Function: scheduled collection for the 103 sports feed.
 *
 * Invoked by Vercel Cron (see vercel.json — two interleaved schedules add
 * up to every 90 minutes), or manually with the CRON_SECRET bearer token.
 * Runs the same collection pass as the CLI (collector.mjs → collectFeed())
 * and publishes the result to Vercel Blob at the stable pathname
 * `feed.json` (addRandomSuffix: false), so the public blob URL never
 * changes between runs. The GitHub Pages feed stays live as a fallback.
 *
 * Auth: when CRON_SECRET is set in the project environment, requests must
 * carry `Authorization: Bearer <CRON_SECRET>` — Vercel Cron sends that
 * header automatically. When CRON_SECRET is unset the call is allowed
 * (first-run convenience only). Responses never contain key material.
 */

import { put } from '@vercel/blob';
import { collectFeed } from '../collector.mjs';
import { persistFeedHistory } from '../history.mjs';
import { persistFeedPredictions } from '../predictions.mjs';
import { persistFeedHealth } from '../health.mjs';
import { persistRundownValidation } from '../rundownValidator.mjs';

// A collection pass can fan out to ESPN (JSON + RSS fallback per league)
// with 15s fetch timeouts; give it generous room over the platform default.
export const maxDuration = 120;

function newsArticleCount(news) {
  return Object.values(news ?? {}).reduce(
    (n, entry) => n + (Array.isArray(entry?.articles) ? entry.articles.length : 0),
    0
  );
}

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers?.authorization ?? '';
    if (auth !== `Bearer ${secret}`) {
      return res.status(401).json({ ok: false, error: 'unauthorized' });
    }
  }
  try {
    const feed = await collectFeed();
    const feedJson = JSON.stringify(feed, null, 2);
    const blob = await put('feed.json', feedJson, {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: 60,
      contentType: 'application/json',
    });
    // Forward accumulation (history.mjs): snapshot the SAME payload under
    // history/ for the Intelligence Engine. Runs only after the feed write
    // above has succeeded; persistFeedHistory is fully guarded and never
    // throws, so a history failure cannot affect the published feed.
    await persistFeedHistory(feedJson, feed.generatedAt);
    // Grading ledger (predictions.mjs): archive the edition's gradable
    // content — line sets, app-model probabilities, pick cards — under
    // predictions/ for the nightly grading job. Same guarantee as the
    // history snapshot: fully guarded, never throws, runs only after
    // the feed write above has succeeded. Its result feeds the health
    // board's archive counters below.
    const archive = await persistFeedPredictions(feed);
    // Source-health board (health.mjs, Phase E): publish health.json
    // beside feed.json, describing this run's sources and gates. Same
    // guarantee again: fully guarded, never throws, runs only after
    // the feed write above has succeeded — a health failure cannot
    // fail or delay the edition (test-proven in tests/health.test.mjs).
    const health = await persistFeedHealth(feed, { archive });
    // TheRundown shadow validator (rundownValidator.mjs, Fix (d)):
    // compares the published board against TheRundown's free-plan
    // data and writes an internal artifact under validation/. Same
    // guarantee as the other sidecars: fully guarded, never throws,
    // runs only after the feed write above has succeeded — and its
    // data never enters the feed (internal-use license; the artifact
    // carries board-side facts and counts only). Until
    // THERUNDOWN_API_KEY is set in the project environment it takes
    // the clean 'not-configured' no-op path.
    const validation = await persistRundownValidation(feed);
    const articles = newsArticleCount(feed.news);
    console.log(
      `collect ok: ${articles} news articles, ` +
        `aggregates: ${Object.keys(feed.aggregates ?? {}).join(', ') || 'none'}, ` +
        `sports configured: ${feed.sportsConfigured.join(', ') || 'none'} ` +
        `-> ${blob.url}`
    );
    return res.status(200).json({
      ok: true,
      generatedAt: feed.generatedAt,
      articles,
      aggregatesSports: Object.keys(feed.aggregates ?? {}),
      sportsConfigured: feed.sportsConfigured,
      feedUrl: blob.url,
      archiveOk: archive.ok,
      healthPublished: health.published,
      rundownValidation: validation.status,
    });
  } catch (err) {
    console.error('collect failed:', err);
    return res
      .status(500)
      .json({ ok: false, error: String(err?.message || err) });
  }
}
