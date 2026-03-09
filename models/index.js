const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const User = sequelize.define('User', {
    phone_number: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true,
    },
    // Add other user fields as needed based on old Django model
}, {
    timestamps: true,
});

const OTP = sequelize.define('OTP', {
    phone_number: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    otp_code: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    expires_at: {
        type: DataTypes.DATE,
        allowNull: false,
    },
    verification_attempts: {
        type: DataTypes.INTEGER,
        defaultValue: 0,
    },
}, {
    timestamps: true,
});

OTP.prototype.isExpired = function () {
    const expiresAt = new Date(this.createdAt.getTime() +30 * 1000);
    return new Date() > expiresAt;
};

const LoginTransaction = sequelize.define('LoginTransaction', {
    phone_number: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    status: {
        type: DataTypes.ENUM('success', 'failed', 'rate_limited'),
        allowNull: false,
    },
    ip: {
        type: DataTypes.STRING,
        allowNull: true,
    },
    timestamp: {
        type: DataTypes.DATE,
        defaultValue: DataTypes.NOW,
    },
}, {
    timestamps: false,
});

module.exports = {
    User,
    OTP,
    LoginTransaction,
    sequelize,
};
