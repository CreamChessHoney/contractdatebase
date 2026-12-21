import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { serializeUser } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateMeDto } from './dto/update-me.dto';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getMe(userId: bigint) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('유저를 찾을 수 없습니다');
    return serializeUser(user);
  }

  async updateMe(userId: bigint, dto: UpdateMeDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('유저를 찾을 수 없습니다');
    if (dto.adultRole && user.track !== 'ADULT') {
      throw new BadRequestException(
        '성인 트랙 유저만 신분을 선택할 수 있습니다',
      );
    }
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        nickname: dto.nickname,
        adultRole: dto.adultRole,
      },
    });
    return serializeUser(updated);
  }
}
