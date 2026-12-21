-- CreateTable
CREATE TABLE `users` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `kakao_id` VARCHAR(64) NOT NULL,
    `nickname` VARCHAR(30) NOT NULL,
    `gender` ENUM('M', 'F') NOT NULL,
    `birthyear` VARCHAR(4) NULL,
    `birthday` VARCHAR(4) NULL,
    `age_range` VARCHAR(16) NULL,
    `track` ENUM('HIGH_SCHOOL', 'ADULT') NOT NULL,
    `adult_role` ENUM('UNIV', 'WORKER', 'ETC') NULL,
    `is_verified` BOOLEAN NOT NULL DEFAULT false,
    `manner_score` DECIMAL(3, 1) NOT NULL DEFAULT 36.5,
    `no_show_count` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `users_kakao_id_key`(`kakao_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tickets` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `host_id` BIGINT NOT NULL,
    `track` ENUM('HIGH_SCHOOL', 'ADULT') NOT NULL,
    `region` ENUM('JAMSIL', 'SEONGSU', 'HONGDAE', 'GANGNAM', 'ETC') NOT NULL,
    `place_name` VARCHAR(30) NOT NULL,
    `event_date` DATE NOT NULL,
    `time_range` VARCHAR(20) NOT NULL,
    `story` VARCHAR(100) NOT NULL,
    `cost_label` VARCHAR(20) NOT NULL,
    `skinship_rule` ENUM('NONE', 'LIGHT_ARM') NOT NULL,
    `calling_rule` ENUM('CASUAL', 'POLITE') NOT NULL,
    `is_urgent` BOOLEAN NOT NULL DEFAULT false,
    `pre_questions` JSON NOT NULL,
    `status` ENUM('OPEN', 'MATCHED', 'CANCELED') NOT NULL DEFAULT 'OPEN',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `tickets_track_status_idx`(`track`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `applications` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `ticket_id` BIGINT NOT NULL,
    `guest_id` BIGINT NOT NULL,
    `answers` JSON NOT NULL,
    `message` VARCHAR(60) NOT NULL,
    `status` ENUM('PENDING', 'CHATTING', 'CONFIRMED', 'CLOSED') NOT NULL DEFAULT 'PENDING',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `applications_ticket_id_status_idx`(`ticket_id`, `status`),
    INDEX `applications_guest_id_idx`(`guest_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `chat_rooms` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `application_id` BIGINT NOT NULL,
    `ticket_id` BIGINT NOT NULL,
    `host_id` BIGINT NOT NULL,
    `guest_id` BIGINT NOT NULL,
    `contract_code` VARCHAR(20) NULL,
    `session_state` ENUM('PRE_CHAT', 'MATCHED', 'ACTIVE_DATE', 'NO_SHOW', 'ENDING_PROMPT', 'EXTENDED', 'CLOSED') NOT NULL DEFAULT 'PRE_CHAT',
    `checked_in_at` DATETIME(3) NULL,
    `expires_at` DATETIME(3) NULL,
    `host_vote` ENUM('NONE', 'END', 'EXTEND') NOT NULL DEFAULT 'NONE',
    `guest_vote` ENUM('NONE', 'END', 'EXTEND') NOT NULL DEFAULT 'NONE',

    UNIQUE INDEX `chat_rooms_application_id_key`(`application_id`),
    INDEX `chat_rooms_ticket_id_session_state_idx`(`ticket_id`, `session_state`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `chat_messages` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `room_id` BIGINT NOT NULL,
    `sender_id` BIGINT NULL,
    `msg_type` ENUM('TEXT', 'SYSTEM', 'CONTRACT') NOT NULL,
    `content` TEXT NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `chat_messages_room_id_created_at_idx`(`room_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `reports` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `reporter_id` BIGINT NOT NULL,
    `target_id` BIGINT NOT NULL,
    `room_id` BIGINT NOT NULL,
    `reason` VARCHAR(255) NOT NULL,
    `handled_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ledger` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `session_id` BIGINT NOT NULL,
    `user_id` BIGINT NOT NULL,
    `action` ENUM('DEPOSIT', 'REFUND', 'REWARD') NOT NULL,
    `amount` DECIMAL(12, 0) NOT NULL,
    `idempotency_key` VARCHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ledger_idempotency_key_key`(`idempotency_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `tickets` ADD CONSTRAINT `tickets_host_id_fkey` FOREIGN KEY (`host_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `applications` ADD CONSTRAINT `applications_ticket_id_fkey` FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `applications` ADD CONSTRAINT `applications_guest_id_fkey` FOREIGN KEY (`guest_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chat_rooms` ADD CONSTRAINT `chat_rooms_application_id_fkey` FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chat_rooms` ADD CONSTRAINT `chat_rooms_ticket_id_fkey` FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chat_rooms` ADD CONSTRAINT `chat_rooms_host_id_fkey` FOREIGN KEY (`host_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chat_rooms` ADD CONSTRAINT `chat_rooms_guest_id_fkey` FOREIGN KEY (`guest_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chat_messages` ADD CONSTRAINT `chat_messages_room_id_fkey` FOREIGN KEY (`room_id`) REFERENCES `chat_rooms`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chat_messages` ADD CONSTRAINT `chat_messages_sender_id_fkey` FOREIGN KEY (`sender_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reports` ADD CONSTRAINT `reports_reporter_id_fkey` FOREIGN KEY (`reporter_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reports` ADD CONSTRAINT `reports_target_id_fkey` FOREIGN KEY (`target_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reports` ADD CONSTRAINT `reports_room_id_fkey` FOREIGN KEY (`room_id`) REFERENCES `chat_rooms`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ledger` ADD CONSTRAINT `ledger_session_id_fkey` FOREIGN KEY (`session_id`) REFERENCES `chat_rooms`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ledger` ADD CONSTRAINT `ledger_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
