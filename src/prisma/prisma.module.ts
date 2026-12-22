import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaService } from './prisma.service';
import { scopedArgs, TrackInterceptor } from './track';

@Global()
@Module({
  providers: [
    {
      provide: PrismaService,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new PrismaService(config).$extends({
          query: {
            $allOperations({ model, operation, args, query }) {
              return query(
                scopedArgs(model, operation, args as Record<string, unknown>),
              );
            },
          },
        }),
    },
    { provide: APP_INTERCEPTOR, useClass: TrackInterceptor },
  ],
  exports: [PrismaService],
})
export class PrismaModule {}
