CREATE TABLE `admin_operation` (
	`userId` integer NOT NULL,
	`clientHash` text NOT NULL,
	`operationId` text NOT NULL,
	`requestHash` text NOT NULL,
	`snapshot` text,
	`expiresAt` integer NOT NULL,
	PRIMARY KEY(`userId`, `clientHash`, `operationId`),
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `admin_operation_expiry_idx` ON `admin_operation` (`expiresAt`) WHERE "admin_operation"."snapshot" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `admin_session` (
	`sessionHash` text PRIMARY KEY NOT NULL,
	`userId` integer NOT NULL,
	`expiresAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `admin_site` (
	`id` integer PRIMARY KEY NOT NULL,
	`siteId` text NOT NULL
);
--> statement-breakpoint
INSERT INTO admin_site (id, siteId) VALUES (1, lower(hex(randomblob(16))));
