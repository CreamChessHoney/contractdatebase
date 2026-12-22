import {
  Controller,
  Get,
  Header,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { PositiveIdPipe } from '../common/positive-id.pipe';
import { AdminGuard } from './admin.guard';
import { AdminReportsService } from './admin-reports.service';

@Controller('admin/reports')
@UseGuards(AdminGuard)
export class AdminReportsController {
  constructor(private readonly reports: AdminReportsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list() {
    return this.reports.pending();
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  handle(@Param('id', PositiveIdPipe) id: bigint) {
    return this.reports.markHandled(id);
  }
}
