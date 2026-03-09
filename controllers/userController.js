const { User, OTP, LoginTransaction } = require('../models');
const twilio = require('twilio');
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');

const twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

const generateTokens = (user) => {
    const payload = { userId: user.id, phone_number: user.phone_number };
    const accessToken = jwt.sign(payload, process.env.JWT_SECRET || 'secret', { expiresIn: '1h' });
    const refreshToken = jwt.sign(payload, process.env.JWT_SECRET || 'secret', { expiresIn: '7d' });
    return { accessToken, refreshToken };
};

exports.sendOtp = async (req, res) => {
    try {
        const { phone_number } = req.body;

        // 1. Validate 10-digit Indian number
        const phoneRegex = /^[6-9]\d{9}$/;
        if (!phoneRegex.test(phone_number)) {
            return res.status(400).json({ status: 'error', message: 'Invalid Indian phone number' });
        }

        const user = await User.findOne({ where: { phone_number } });
        const user_type = user ? 'Existing User' : 'New User';

        // 2. Rate Limit: Max 3 OTP requests per hour (DB check)
        const oneHourAgo = new Date(Date.now() - 30 * 1000);
        const recentRequests = await OTP.count({
            where: {
                phone_number,
                createdAt: {
                    [Op.gte]: oneHourAgo
                }
            }
        });

        if (recentRequests >= 3) {
            await LoginTransaction.create({ phone_number, status: 'rate_limited', ip: req.ip || req.connection.remoteAddress });
            return res.status(429).json({ status: 'error', message: 'Rate limit exceeded. Try again after an hour.' });
        }

        // 3. Generate 6-digit OTP
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 mins

        // Save OTP to DB
        await OTP.create({ phone_number, otp_code: otpCode, expires_at: expiresAt });

        // 4. Send via Twilio with fallback
        try {
            if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
                await twilioClient.messages.create({
                    body: `Your Goapp login OTP is ${otpCode}. It is valid for 5 minutes.`,
                    from: process.env.TWILIO_PHONE_NUMBER,
                    to: `+91${phone_number}`
                });
            } else {
                console.log(`[DEBUG] Twilio credentials missing. Skipped sending OTP.`);
                console.log(`[DEBUG] Generated OTP for ${phone_number}:`, otpCode);
            }
        } catch (twilioError) {
            console.log(`[DEBUG fallback] Twilio Failed: ${twilioError.message}`);
            console.log(`[DEBUG fallback] Generated OTP for ${phone_number}:`, otpCode);
        }

        res.status(200).json({ status: 'success', message: 'OTP sent successfully', user_type });

    } catch (error) {
        console.error('Send OTP Error:', error);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

exports.verifyOtp = async (req, res) => {
    try {
        const { phone_number, otp_code } = req.body;

        // Find the latest active OTP
        const latestOtp = await OTP.findOne({
            where: { phone_number },
            order: [['createdAt', 'DESC']]
        });

        if (!latestOtp) {
            await LoginTransaction.create({ phone_number, status: 'failed', ip: req.ip || req.connection.remoteAddress });
            return res.status(400).json({ status: 'error', message: 'No OTP found' });
        }

        if (latestOtp.verification_attempts >= 3) {
            await LoginTransaction.create({ phone_number, status: 'failed', ip: req.ip || req.connection.remoteAddress });
            return res.status(400).json({ status: 'error', message: 'Maximum attempts reached' });
        }

        if (latestOtp.isExpired ? latestOtp.isExpired() : (new Date() > latestOtp.expires_at)) {
            await LoginTransaction.create({ phone_number, status: 'failed', ip: req.ip || req.connection.remoteAddress });
            return res.status(400).json({ status: 'error', message: 'OTP has expired' });
        }

        if (latestOtp.otp_code !== otp_code) {
            await latestOtp.increment('verification_attempts');
            await LoginTransaction.create({ phone_number, status: 'failed', ip: req.ip || req.connection.remoteAddress });
            return res.status(400).json({ status: 'error', message: 'Invalid OTP' });
        }

        // OTP matched successfully. Determine User
        let [user, created] = await User.findOrCreate({
            where: { phone_number },
        });

        const user_type = created ? 'New User' : 'Existing User';
        const tokens = generateTokens(user);

        await LoginTransaction.create({ phone_number, status: 'success', ip: req.ip || req.connection.remoteAddress });

        return res.status(200).json({
            status: 'success',
            message: created ? 'User created and logged in' : 'Login successful',
            user_type,
            data: {
                user: { id: user.id, phone_number: user.phone_number },
                tokens
            }
        });

    } catch (error) {
        console.error('Verify OTP Error:', error);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

exports.resendOtp = async (req, res) => {
    try {
        const { phone_number } = req.body;

        // 1. Validate 10-digit Indian number
        const phoneRegex = /^[6-9]\d{9}$/;
        if (!phoneRegex.test(phone_number)) {
            return res.status(400).json({ status: 'error', message: 'Invalid Indian phone number' });
        }

        const user = await User.findOne({ where: { phone_number } });
        const user_type = user ? 'Existing User' : 'New User';

        // 2. Rate Limit: Max 3 OTP requests per hour (DB check)
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
        const recentRequests = await OTP.count({
            where: {
                phone_number,
                createdAt: {
                    [Op.gte]: oneHourAgo
                }
            }
        });

        if (recentRequests >= 3) {
            await LoginTransaction.create({ phone_number, status: 'rate_limited', ip: req.ip || req.connection.remoteAddress });
            return res.status(429).json({ status: 'error', message: 'Rate limit exceeded. Try again after an hour.' });
        }

        // 3. Generate 6-digit OTP
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 mins

        // Save OTP to DB
        await OTP.create({ phone_number, otp_code: otpCode, expires_at: expiresAt });

        // Log transaction
        await LoginTransaction.create({ phone_number, status: 'success', ip: req.ip || req.connection.remoteAddress });

        // 4. Send via Twilio with fallback
        try {
            if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
                await twilioClient.messages.create({
                    body: `Your Goapp login OTP is ${otpCode}. It is valid for 5 minutes.`,
                    from: process.env.TWILIO_PHONE_NUMBER,
                    to: `+91${phone_number}`
                });
            } else {
                console.log(`[DEBUG] Twilio credentials missing. Skipped sending OTP.`);
                console.log(`[DEBUG] Generated OTP for ${phone_number}:`, otpCode);
            }
        } catch (twilioError) {
            console.log(`[DEBUG fallback] Twilio Failed: ${twilioError.message}`);
            console.log(`[DEBUG fallback] Generated OTP for ${phone_number}:`, otpCode);
        }

        res.status(200).json({ status: 'success', message: 'OTP resent successfully', user_type });

    } catch (error) {
        console.error('Resend OTP Error:', error);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};
