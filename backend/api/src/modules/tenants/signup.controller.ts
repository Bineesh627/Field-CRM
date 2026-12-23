import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, Public } from '../../kernel/auth/access.js';
import type { RequestMeta } from '../../kernel/request.js';
import { SignupDto, VerifySignupDto } from './dto.js';
import { SignupService } from './signup.service.js';

@ApiTags('signup')
@Controller('api/v1/signup')
export class SignupController {
  constructor(private readonly signup: SignupService) {}

  @Post()
  @Public()
  @HttpCode(202)
  async request(@Body() body: SignupDto, @Meta() meta: RequestMeta) {
    await this.signup.request(body, meta);
    return { message: 'Check your email to finish creating your workspace.' };
  }

  @Post('verify')
  @Public()
  @HttpCode(201)
  verify(@Body() body: VerifySignupDto, @Meta() meta: RequestMeta) {
    return this.signup.verify(body.token, meta);
  }
}
