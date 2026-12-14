-- Rows stored before 0008 came straight from their author (boosts were not stored yet):
-- the delivering actor is the author.
UPDATE `inbox_items`
SET `author_uri` = (
  SELECT `uri` FROM `remote_actors` WHERE `remote_actors`.`id` = `inbox_items`.`remote_actor_id`
)
WHERE `author_uri` IS NULL AND `activity_type` IN ('Create', 'Update');
