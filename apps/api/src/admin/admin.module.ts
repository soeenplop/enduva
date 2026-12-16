import { Module } from '@nestjs/common';

import { AdminController } from './admin.controller.js';

/** The admin area (task 5.3, ADR-0012). */
@Module({ controllers: [AdminController] })
export class AdminModule {}
