export function videoMediaInUse(db, workspaceId, id) {
  const running = "status IN ('queued','running')";
  if (
    db
      .prepare(
        'SELECT 1 FROM video_clips WHERE workspace_id=? AND source_id=? AND ' +
          running +
          ' UNION ALL SELECT 1 FROM video_analyses WHERE workspace_id=? AND source_id=? AND ' +
          running +
          ' LIMIT 1',
      )
      .get(workspaceId, id, workspaceId, id)
  )
    return true;
  return Boolean(
    db
      .prepare(
        'SELECT 1 FROM video_scene_jobs j,json_each(j.scenes) scene WHERE j.workspace_id=? AND j.' +
          running +
          " AND json_extract(scene.value,'$.imageId')=? LIMIT 1",
      )
      .get(workspaceId, id),
  );
}
export function resourceMailInUse(db, workspaceId, id) {
  return !!db
    .prepare(
      `SELECT 1 FROM engagement_rules r JOIN social_accounts a ON a.id=r.account
    WHERE a.workspace_id=? AND r.enabled=1 AND json_extract(r.config,'$.mail.document')=?
    UNION ALL SELECT 1 FROM engagement_actions j JOIN engagement_events e ON e.id=j.event JOIN social_accounts a ON a.id=e.account
    WHERE a.workspace_id=? AND j.state IN ('queued','sending') AND json_extract(j.payload,'$.mail.document')=? LIMIT 1`,
    )
    .get(workspaceId, id, workspaceId, id);
}
