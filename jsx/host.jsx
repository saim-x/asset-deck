/* Asset Deck — ExtendScript Host Bridge for Adobe Premiere Pro (ES3 Strict) */
/* Compatible with Adobe Premiere Pro 2022–2026+ (Windows & macOS)           */

var AD_HOST = (function () {
  var TICKS_PER_SECOND = 254016000000;

  function escapeJson(str) {
    if (str === null || str === undefined) return "";
    return String(str)
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\b/g, "\\b")
      .replace(/\f/g, "\\f")
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
  }

  function serializeJson(val) {
    if (val === null || val === undefined) return "null";
    var t = typeof val;
    if (t === "boolean") return val ? "true" : "false";
    if (t === "number") return isFinite(val) ? String(val) : "null";
    if (t === "string") return '"' + escapeJson(val) + '"';
    if (val instanceof Array) {
      var arrParts = [];
      for (var i = 0; i < val.length; i++) {
        arrParts.push(serializeJson(val[i]));
      }
      return "[" + arrParts.join(",") + "]";
    }
    var objParts = [];
    for (var k in val) {
      if (!val.hasOwnProperty(k)) continue;
      if (val[k] === undefined) continue;
      objParts.push('"' + escapeJson(k) + '":' + serializeJson(val[k]));
    }
    return "{" + objParts.join(",") + "}";
  }

  function ok(payload) {
    var out = { ok: true };
    if (payload) {
      for (var k in payload) {
        if (payload.hasOwnProperty(k)) {
          out[k] = payload[k];
        }
      }
    }
    return serializeJson(out);
  }

  function fail(msg) {
    return serializeJson({ ok: false, error: String(msg || "Unknown host error.") });
  }

  function parseJsonSafe(str) {
    if (typeof JSON !== "undefined" && JSON && typeof JSON.parse === "function") {
      return JSON.parse(str);
    }
    return eval("(" + str + ")");
  }

  function trimStr(s) {
    return String(s || "").replace(/^\s+|\s+$/g, "");
  }

  function normalizePath(p) {
    var s = String(p || "").replace(/\\/g, "/").replace(/\/+/g, "/");
    if (s.length > 1 && s.charAt(s.length - 1) === "/") {
      s = s.substring(0, s.length - 1);
    }
    return s.toLowerCase();
  }

  function makeTimeFromTicks(ticks) {
    var t = new Time();
    t.ticks = String(Math.round(ticks));
    return t;
  }

  function findOrCreateBin(parent, name) {
    if (!parent || !parent.children) return null;
    for (var i = 0; i < parent.children.numItems; i++) {
      var item = parent.children[i];
      if (item && item.type === ProjectItemType.BIN && item.name === name) {
        return item;
      }
    }
    return parent.createBin(name);
  }

  function findOrCreateBinPath(binParts) {
    var cur = app.project.rootItem;
    for (var i = 0; i < binParts.length; i++) {
      var seg = trimStr(binParts[i]);
      if (!seg) continue;
      cur = findOrCreateBin(cur, seg);
      if (!cur) return app.project.rootItem;
    }
    return cur;
  }

  function findExistingItemByPath(folder, targetNorm) {
    if (!folder || !folder.children) return null;
    for (var i = 0; i < folder.children.numItems; i++) {
      var item = folder.children[i];
      if (!item) continue;
      if (item.type === ProjectItemType.BIN) {
        var found = findExistingItemByPath(item, targetNorm);
        if (found) return found;
      } else {
        try {
          var mp = item.getMediaPath();
          if (mp && normalizePath(mp) === targetNorm) {
            return item;
          }
        } catch (e) {}
      }
    }
    return null;
  }

  function importOrReuse(filePath, binParts, binMode, isRendered) {
    var targetNorm = normalizePath(filePath);
    var rootBin = findOrCreateBin(app.project.rootItem, "Asset Deck");
    var existing = findExistingItemByPath(rootBin, targetNorm);
    if (existing) return existing;

    existing = findExistingItemByPath(app.project.rootItem, targetNorm);
    if (existing) return existing;

    var destBin = rootBin;
    if (isRendered) {
      destBin = findOrCreateBinPath(["Asset Deck", "_Renders"]);
    } else if (binMode !== "flat" && binParts && binParts.length) {
      destBin = findOrCreateBinPath(["Asset Deck"].concat(binParts));
    }

    var okImport = app.project.importFiles([filePath], true, destBin, false);
    if (!okImport) {
      return null;
    }

    existing = findExistingItemByPath(destBin, targetNorm);
    if (!existing) {
      existing = findExistingItemByPath(app.project.rootItem, targetNorm);
    }
    return existing;
  }

  function isTrackLockedSafe(track) {
    if (!track) return true;
    try {
      return Boolean(track.isLocked());
    } catch (e) {
      return false;
    }
  }

  function isTrackFreeAtRange(track, startTicks, endTicks) {
    if (!track || !track.clips) return false;
    for (var i = 0; i < track.clips.numItems; i++) {
      var clip = track.clips[i];
      if (!clip) continue;
      var cStart = Number(clip.start.ticks);
      var cEnd = Number(clip.end.ticks);
      if (cEnd > startTicks && cStart < endTicks) {
        return false;
      }
    }
    return true;
  }

  function estimateClipDurationTicks(item, fallbackSeconds) {
    try {
      var outPt = item.getOutPoint();
      var inPt = item.getInPoint();
      if (outPt && inPt && Number(outPt.ticks) > Number(inPt.ticks)) {
        return Number(outPt.ticks) - Number(inPt.ticks);
      }
    } catch (e) {}
    return Math.round((fallbackSeconds || 4) * TICKS_PER_SECOND);
  }

  function getTargetedIndex(tracks) {
    if (!tracks || tracks.numTracks === 0) return -1;
    for (var i = 0; i < tracks.numTracks; i++) {
      try {
        if (tracks[i].isTargeted()) return i;
      } catch (e) {}
    }
    return 0;
  }

  function pickTrackIndex(tracks, startTicks, durTicks, preferredIdx, useFreeTrack, minIdx) {
    if (!tracks || tracks.numTracks === 0) {
      return { idx: -1, error: "No tracks available in active sequence." };
    }
    var endTicks = startTicks + Math.max(durTicks, Math.round(TICKS_PER_SECOND * 0.25));
    var floorIdx = typeof minIdx === "number" && minIdx >= 0 ? minIdx : 0;
    var startIdx =
      typeof preferredIdx === "number" && preferredIdx >= floorIdx && preferredIdx < tracks.numTracks
        ? preferredIdx
        : floorIdx;

    if (!useFreeTrack) {
      if (startIdx < tracks.numTracks && !isTrackLockedSafe(tracks[startIdx])) {
        return { idx: startIdx, error: "" };
      }
      return { idx: -1, error: "Targeted track is locked." };
    }

    if (
      startIdx < tracks.numTracks &&
      !isTrackLockedSafe(tracks[startIdx]) &&
      isTrackFreeAtRange(tracks[startIdx], startTicks, endTicks)
    ) {
      return { idx: startIdx, error: "" };
    }

    for (var i = floorIdx; i < tracks.numTracks; i++) {
      if (isTrackLockedSafe(tracks[i])) continue;
      if (isTrackFreeAtRange(tracks[i], startTicks, endTicks)) {
        return { idx: i, error: "" };
      }
    }

    for (var j = tracks.numTracks - 1; j >= 0; j--) {
      if (!isTrackLockedSafe(tracks[j])) {
        return { idx: j, error: "" };
      }
    }

    return { idx: -1, error: "All tracks are locked." };
  }

  function snapshotTrackClips(tracks) {
    var snap = {};
    if (!tracks) return snap;
    for (var t = 0; t < tracks.numTracks; t++) {
      var tr = tracks[t];
      if (!tr || !tr.clips) continue;
      for (var c = 0; c < tr.clips.numItems; c++) {
        var clip = tr.clips[c];
        if (!clip) continue;
        var mp = "";
        try {
          mp = clip.projectItem ? normalizePath(clip.projectItem.getMediaPath()) : "";
        } catch (e) {}
        var key = t + "|" + clip.start.ticks + "|" + clip.end.ticks + "|" + mp;
        snap[key] = (snap[key] || 0) + 1;
      }
    }
    return snap;
  }

  function findNewlyInsertedClips(tracks, preSnap, targetNorm, startTicks) {
    var found = [];
    if (!tracks) return found;
    var seen = {};
    for (var t = 0; t < tracks.numTracks; t++) {
      var tr = tracks[t];
      if (!tr || !tr.clips) continue;
      for (var c = tr.clips.numItems - 1; c >= 0; c--) {
        var clip = tr.clips[c];
        if (!clip || !clip.projectItem) continue;
        var mp = "";
        try {
          mp = normalizePath(clip.projectItem.getMediaPath());
        } catch (e) {}
        if (mp !== targetNorm) continue;
        var diff = Math.abs(Number(clip.start.ticks) - startTicks);
        if (diff > TICKS_PER_SECOND * 0.5) continue;

        var key = t + "|" + clip.start.ticks + "|" + clip.end.ticks + "|" + mp;
        seen[key] = (seen[key] || 0) + 1;
        var prevCount = preSnap[key] || 0;
        if (seen[key] > prevCount) {
          found.push(clip);
        }
      }
    }
    return found;
  }

  function findInsertedClipOnTrack(track, targetNorm, startTicks) {
    if (!track || !track.clips) return null;
    for (var i = track.clips.numItems - 1; i >= 0; i--) {
      var clip = track.clips[i];
      if (!clip || !clip.projectItem) continue;
      try {
        var mp = clip.projectItem.getMediaPath();
        var diff = Math.abs(Number(clip.start.ticks) - startTicks);
        if (mp && normalizePath(mp) === targetNorm && diff < TICKS_PER_SECOND * 0.5) {
          return clip;
        }
      } catch (e) {}
    }
    return null;
  }

  function applyLinearVolumeToClip(clip, volumeGain) {
    if (!clip || !clip.components || typeof volumeGain !== "number") return false;
    var clamped = Math.max(0.0, Math.min(2.0, volumeGain));
    if (Math.abs(clamped - 1.0) < 0.005) return false;
    // Premiere Pro linear level mapping: 0.177827941 ~= 0 dB
    var linearVal = clamped * 0.177827941;
    for (var c = 0; c < clip.components.numItems; c++) {
      var comp = clip.components[c];
      if (!comp) continue;
      var cname = String(comp.displayName || "").toLowerCase();
      var cmatch = String(comp.matchName || "").toLowerCase();
      if (cname === "volume" || cmatch.indexOf("volume") !== -1) {
        for (var p = 0; p < comp.properties.numItems; p++) {
          var prop = comp.properties[p];
          var pname = String(prop.displayName || "").toLowerCase();
          if (pname === "level" || p === 1) {
            try {
              prop.setValue(linearVal, true);
              return true;
            } catch (e) {}
          }
        }
      }
    }
    return false;
  }

  function parseDimensionsFromProjectMetadata(item) {
    try {
      var meta = String(item.getProjectMetadata() || "");
      var m = meta.match(/VideoInfo[^>]*>\s*(\d+)\s*x\s*(\d+)/i);
      if (m && m.length >= 3) {
        return { width: parseInt(m[1], 10), height: parseInt(m[2], 10) };
      }
    } catch (e) {}
    return null;
  }

  function applyFrameScaleToClip(clip, item, seq, mode, reqWidth, reqHeight) {
    if (!clip || !clip.components || !seq || !mode || mode === "none") return false;
    var seqW = Number(seq.frameSizeHorizontal || 0);
    var seqH = Number(seq.frameSizeVertical || 0);
    if (seqW <= 0 || seqH <= 0) return false;

    var srcW = typeof reqWidth === "number" && reqWidth > 0 ? reqWidth : 0;
    var srcH = typeof reqHeight === "number" && reqHeight > 0 ? reqHeight : 0;
    if (srcW <= 0 || srcH <= 0) {
      var parsed = parseDimensionsFromProjectMetadata(item);
      if (parsed) {
        srcW = parsed.width;
        srcH = parsed.height;
      }
    }
    if (srcW <= 0 || srcH <= 0) return false;

    var ratioW = seqW / srcW;
    var ratioH = seqH / srcH;
    var factor = mode === "fill" ? Math.max(ratioW, ratioH) : Math.min(ratioW, ratioH);
    var scalePct = Math.round(factor * 10000) / 100;
    if (!isFinite(scalePct) || scalePct <= 0 || Math.abs(scalePct - 100) < 0.1) {
      return false;
    }

    for (var c = 0; c < clip.components.numItems; c++) {
      var comp = clip.components[c];
      if (!comp) continue;
      var cname = String(comp.displayName || "").toLowerCase();
      var cmatch = String(comp.matchName || "").toLowerCase();
      if (cname === "motion" || cmatch === "ae.adbe motion") {
        for (var p = 0; p < comp.properties.numItems; p++) {
          var prop = comp.properties[p];
          var pname = String(prop.displayName || "").toLowerCase();
          if (pname === "scale") {
            try {
              prop.setValue(scalePct, true);
              return true;
            } catch (e) {}
          }
        }
      }
    }
    return false;
  }

  function withTemporaryInOut(item, inSec, outSec, fn) {
    var hasRange =
      typeof inSec === "number" &&
      typeof outSec === "number" &&
      isFinite(inSec) &&
      isFinite(outSec) &&
      outSec > inSec + 0.02;

    if (!hasRange) {
      return fn();
    }

    var hadPrevIn = false;
    var hadPrevOut = false;
    var prevInTicks = "";
    var prevOutTicks = "";

    try {
      var pi = item.getInPoint(4);
      if (pi && pi.ticks !== undefined) {
        prevInTicks = String(pi.ticks);
        hadPrevIn = true;
      }
    } catch (e) {}
    try {
      var po = item.getOutPoint(4);
      if (po && po.ticks !== undefined) {
        prevOutTicks = String(po.ticks);
        hadPrevOut = true;
      }
    } catch (e) {}

    try {
      var inTicksStr = String(Math.round(Math.max(0, inSec) * TICKS_PER_SECOND));
      var outTicksStr = String(Math.round(outSec * TICKS_PER_SECOND));
      try {
        item.setInPoint(inTicksStr, 4);
        item.setOutPoint(outTicksStr, 4);
      } catch (e2) {}
      return fn();
    } finally {
      try {
        if (hadPrevIn && prevInTicks) {
          item.setInPoint(prevInTicks, 4);
        } else if (typeof item.clearInPoint === "function") {
          item.clearInPoint();
        }
      } catch (e3) {}
      try {
        if (hadPrevOut && prevOutTicks) {
          item.setOutPoint(prevOutTicks, 4);
        } else if (typeof item.clearOutPoint === "function") {
          item.clearOutPoint();
        }
      } catch (e4) {}
    }
  }

  function insertSingleInternal(seq, req, startTimeObj, minVideoIdx, minAudioIdx) {
    var filePath = req.path;
    var kind = req.kind || "video";
    var withAudio = req.withAudio !== false;
    var volume = typeof req.volume === "number" ? req.volume : 1.0;
    var useFreeTrack = req.useFreeTrack !== false;
    var insertMode = req.insertMode === "ripple" ? "ripple" : "overwrite";
    var frameScale = req.frameScale || "none";
    var binMode = req.binMode === "flat" ? "flat" : "mirror";
    var isRendered = Boolean(req.isRendered);
    var inSeconds = typeof req.inSeconds === "number" ? req.inSeconds : null;
    var outSeconds = typeof req.outSeconds === "number" ? req.outSeconds : null;

    var item = importOrReuse(filePath, req.binParts || [], binMode, isRendered);
    if (!item) {
      return { ok: false, error: "Could not import file: " + filePath };
    }

    var startTicks = Number(startTimeObj.ticks);
    var durTicks =
      inSeconds !== null && outSeconds !== null && outSeconds > inSeconds + 0.02
        ? Math.round((outSeconds - inSeconds) * TICKS_PER_SECOND)
        : estimateClipDurationTicks(item, kind === "image" ? 5 : 4);
    var targetNorm = normalizePath(filePath);

    var prefV = getTargetedIndex(seq.videoTracks);
    var prefA = getTargetedIndex(seq.audioTracks);

    if (kind === "audio") {
      var aPick = pickTrackIndex(seq.audioTracks, startTicks, durTicks, prefA, useFreeTrack, minAudioIdx);
      if (aPick.idx < 0) return { ok: false, error: aPick.error || "No audio tracks available." };

      var aTrack = seq.audioTracks[aPick.idx];
      withTemporaryInOut(item, isRendered ? null : inSeconds, isRendered ? null : outSeconds, function () {
        if (insertMode === "ripple") {
          aTrack.insertClip(item, startTimeObj);
        } else {
          aTrack.overwriteClip(item, startTimeObj);
        }
      });

      var insertedAudio = findInsertedClipOnTrack(aTrack, targetNorm, startTicks);
      var actualDurTicks = durTicks;
      var volApplied = false;
      if (insertedAudio) {
        actualDurTicks = Math.max(1, Number(insertedAudio.end.ticks) - Number(insertedAudio.start.ticks));
        if (!isRendered) {
          volApplied = applyLinearVolumeToClip(insertedAudio, volume);
        }
      }

      return {
        ok: true,
        action: insertMode === "ripple" ? "ripple-inserted" : "inserted",
        track: "A" + (aPick.idx + 1),
        trackIdx: aPick.idx,
        name: item.name,
        volumeApplied: volApplied,
        durationTicks: actualDurTicks,
        baked: isRendered
      };
    }

    // Video or Image
    var vPick = pickTrackIndex(seq.videoTracks, startTicks, durTicks, prefV, useFreeTrack, minVideoIdx);
    if (vPick.idx < 0) return { ok: false, error: vPick.error || "No video tracks available." };

    var vTrack = seq.videoTracks[vPick.idx];
    var preAudioSnap = kind === "video" ? snapshotTrackClips(seq.audioTracks) : null;

    withTemporaryInOut(item, inSeconds, outSeconds, function () {
      if (insertMode === "ripple") {
        vTrack.insertClip(item, startTimeObj);
      } else {
        vTrack.overwriteClip(item, startTimeObj);
      }
    });

    var insertedVideo = findInsertedClipOnTrack(vTrack, targetNorm, startTicks);
    var actualVideoDurTicks = durTicks;
    var scaled = false;
    if (insertedVideo) {
      actualVideoDurTicks = Math.max(1, Number(insertedVideo.end.ticks) - Number(insertedVideo.start.ticks));
      scaled = applyFrameScaleToClip(insertedVideo, item, seq, frameScale, req.width, req.height);
    }

    if (kind === "video") {
      var newAudioClips = findNewlyInsertedClips(seq.audioTracks, preAudioSnap, targetNorm, startTicks);
      if (!withAudio) {
        for (var ai = 0; ai < newAudioClips.length; ai++) {
          try {
            newAudioClips[ai].remove(false, true);
          } catch (e) {}
        }
      } else if (Math.abs(volume - 1.0) >= 0.005) {
        for (var aj = 0; aj < newAudioClips.length; aj++) {
          applyLinearVolumeToClip(newAudioClips[aj], volume);
        }
      }
    }

    return {
      ok: true,
      action: insertMode === "ripple" ? "ripple-inserted" : "inserted",
      track: "V" + (vPick.idx + 1) + (kind === "video" && !withAudio ? " (video only)" : ""),
      trackIdx: vPick.idx,
      name: item.name,
      scaled: scaled,
      durationTicks: actualVideoDurTicks
    };
  }

  return {
    ping: function () {
      var hasProj = Boolean(app && app.project);
      var seqName = "";
      var seqW = 0;
      var seqH = 0;
      var vTracks = 0;
      var aTracks = 0;
      if (hasProj && app.project.activeSequence) {
        var seq = app.project.activeSequence;
        seqName = seq.name || "";
        seqW = Number(seq.frameSizeHorizontal || 0);
        seqH = Number(seq.frameSizeVertical || 0);
        vTracks = seq.videoTracks ? seq.videoTracks.numTracks : 0;
        aTracks = seq.audioTracks ? seq.audioTracks.numTracks : 0;
      }
      return ok({
        hasProject: hasProj,
        sequenceName: seqName,
        sequenceWidth: seqW,
        sequenceHeight: seqH,
        videoTracks: vTracks,
        audioTracks: aTracks,
        version: app.version || ""
      });
    },

    importOnly: function (jsonStr) {
      try {
        if (!app.project) return fail("Open a Premiere Pro project first.");
        var req = parseJsonSafe(jsonStr);
        var item = importOrReuse(req.path, req.binParts || [], req.binMode || "mirror", Boolean(req.isRendered));
        if (!item) return fail("Could not import file into project.");
        return ok({ action: "imported", name: item.name });
      } catch (e) {
        return fail("Import failed: " + e.toString());
      }
    },

    importBatch: function (jsonStr) {
      try {
        if (!app.project) return fail("Open a Premiere Pro project first.");
        var req = parseJsonSafe(jsonStr);
        var list = req.items || [];
        var binMode = req.binMode || "mirror";
        var imported = 0;
        var failed = 0;
        for (var i = 0; i < list.length; i++) {
          var entry = list[i];
          if (!entry || !entry.path) continue;
          var item = importOrReuse(entry.path, entry.binParts || [], binMode, Boolean(entry.isRendered));
          if (item) imported++;
          else failed++;
        }
        return ok({ action: "imported-batch", count: imported, failed: failed });
      } catch (e) {
        return fail("Batch import failed: " + e.toString());
      }
    },

    insertAsset: function (jsonStr) {
      try {
        if (!app.project) return fail("Open a Premiere Pro project first.");
        var seq = app.project.activeSequence;
        if (!seq) return fail("Open an active sequence first.");
        var req = parseJsonSafe(jsonStr);
        var cti = seq.getPlayerPosition();
        var res = insertSingleInternal(seq, req, cti, 0, 0);
        if (!res.ok) return fail(res.error);
        return ok(res);
      } catch (e) {
        return fail("Insert failed: " + e.toString());
      }
    },

    insertBatch: function (jsonStr) {
      try {
        if (!app.project) return fail("Open a Premiere Pro project first.");
        var seq = app.project.activeSequence;
        if (!seq) return fail("Open an active sequence first.");
        var req = parseJsonSafe(jsonStr);
        var list = req.items || [];
        if (!list.length) return fail("No items selected.");

        var layout = req.layout === "stacked" ? "stacked" : "sequential";
        var baseCti = seq.getPlayerPosition();
        var cursorTicks = Number(baseCti.ticks);
        var insertedCount = 0;
        var failedCount = 0;
        var tracks = [];
        var nextVMin = 0;
        var nextAMin = 0;

        for (var i = 0; i < list.length; i++) {
          var entry = list[i];
          if (!entry || !entry.path) continue;
          var timeObj = layout === "sequential" && i > 0 ? makeTimeFromTicks(cursorTicks) : baseCti;
          var res = insertSingleInternal(
            seq,
            entry,
            timeObj,
            layout === "stacked" ? nextVMin : 0,
            layout === "stacked" ? nextAMin : 0
          );
          if (res.ok) {
            insertedCount++;
            tracks.push(res.track);
            if (layout === "sequential") {
              cursorTicks += res.durationTicks || TICKS_PER_SECOND;
            } else {
              if (entry.kind === "audio") nextAMin = (res.trackIdx || 0) + 1;
              else nextVMin = (res.trackIdx || 0) + 1;
            }
          } else {
            failedCount++;
          }
        }

        if (insertedCount === 0) {
          return fail("Could not insert selected items.");
        }
        return ok({
          action: "inserted-batch",
          layout: layout,
          count: insertedCount,
          failed: failedCount,
          tracks: tracks.join(", ")
        });
      } catch (e) {
        return fail("Batch insert failed: " + e.toString());
      }
    }
  };
})();
