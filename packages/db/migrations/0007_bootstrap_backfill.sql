-- Instances that already have accounts are bootstrapped even if instance_settings had no row
-- when 0006 ran (its UPDATE would then have matched nothing).
INSERT INTO `instance_settings` (`id`, `bootstrapped`)
SELECT 1, 1 WHERE EXISTS (SELECT 1 FROM `users`)
ON CONFLICT(`id`) DO UPDATE SET `bootstrapped` = 1;
